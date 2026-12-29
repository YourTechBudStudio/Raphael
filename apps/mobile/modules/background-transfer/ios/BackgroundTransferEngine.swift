import Foundation
import Security
import UIKit

// MARK: - Wire & Journal Models

struct PreparedRequestSpec: Codable {
  let url: String
  let method: String
  let headers: [String: String]
}

struct FinalRequestSpec: Codable {
  let url: String
  let method: String
  let headers: [String: String]
  let body: String
}

struct FrozenJobFileSpec: Codable {
  let id: String
  let stagingKey: String
  let upload: PreparedRequestSpec
  let uploadId: Int?
}

struct FrozenJobSpec: Codable {
  let jobId: String
  let requestId: String
  let endpoint: String
  let kind: String
  let files: [FrozenJobFileSpec]
  let final: FinalRequestSpec
}

struct JournalResult: Codable {
  let kind: String
  let fileId: String?
  let status: Int?
  let body: String?
  let bytesSent: Bool?

  static func answered(fileId: String?, status: Int, body: String) -> JournalResult {
    JournalResult(kind: "answered", fileId: fileId, status: status, body: body, bytesSent: nil)
  }

  static func failed(fileId: String?, bytesSent: Bool) -> JournalResult {
    JournalResult(kind: "failed", fileId: fileId, status: nil, body: nil, bytesSent: bytesSent)
  }

  static func missingLocal(fileId: String) -> JournalResult {
    JournalResult(kind: "missing_local", fileId: fileId, status: nil, body: nil, bytesSent: nil)
  }

  static func cancelled() -> JournalResult {
    JournalResult(kind: "cancelled", fileId: nil, status: nil, body: nil, bytesSent: nil)
  }
}

struct JournalEntry: Codable {
  let spec: FrozenJobSpec
  var uploads: [String: Int]
  var attempts: [String: Int]
  var sawBytesSent: [String: Bool]
  var finalMayHaveBeenSent: Bool
  var finalAttempt: Int
  var cancelled: Bool
  var result: JournalResult?
}

// MARK: - Credential Store (Keychain, AfterFirstUnlockThisDeviceOnly)

struct StoredCredential: Codable {
  let endpoint: String
  let apiKey: String
}

enum CredentialStore {
  private static var service: String {
    let bundleId = Bundle.main.bundleIdentifier ?? "studio.yourtechbud.raphael"
    return "\(bundleId).bgtransfer.credential"
  }

  private static let account = "server_credential"

  static func normalizeEndpoint(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    while s.hasSuffix("/") {
      s.removeLast()
    }
    return s
  }

  private static func baseQuery() -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
  }

  static func set(endpoint: String, apiKey: String) throws {
    let cred = StoredCredential(endpoint: normalizeEndpoint(endpoint), apiKey: apiKey)
    let data = try JSONEncoder().encode(cred)
    SecItemDelete(baseQuery() as CFDictionary)
    var query = baseQuery()
    query[kSecValueData as String] = data
    query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let status = SecItemAdd(query as CFDictionary, nil)
    if status != errSecSuccess {
      throw NSError(domain: NSOSStatusErrorDomain, code: Int(status), userInfo: nil)
    }
  }

  static func clear() {
    SecItemDelete(baseQuery() as CFDictionary)
  }

  static func get() -> StoredCredential? {
    var query = baseQuery()
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    guard status == errSecSuccess, let data = result as? Data else {
      return nil
    }
    return try? JSONDecoder().decode(StoredCredential.self, from: data)
  }

  static func matchingApiKey(forJobEndpoint jobEndpoint: String, requestUrl: String) -> String? {
    guard let cred = get(), !cred.endpoint.isEmpty, !cred.apiKey.isEmpty else {
      return nil
    }
    let normalizedJob = normalizeEndpoint(jobEndpoint)
    guard normalizedJob == cred.endpoint else {
      return nil
    }
    guard requestUrl == cred.endpoint || requestUrl.hasPrefix(cred.endpoint + "/") else {
      return nil
    }
    return cred.apiKey
  }
}

// MARK: - No-Redirect Delegate for Foreground Fast-Path Session

private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    // Refuse redirects on the foreground session so Authorization is never forwarded elsewhere.
    // Note: iOS background URLSessions follow redirects without consulting this delegate.
    completionHandler(nil)
  }
}

// MARK: - Background Transfer Engine

final class BackgroundTransferEngine: NSObject, URLSessionDataDelegate {
  static let shared = BackgroundTransferEngine()

  private static let maxAttempts = 3
  private static let defaultIosUploadCutoffSeconds: TimeInterval = 6 * 3600
  private static let finalFallbackDelaySeconds: TimeInterval = 30
  private static let progressThrottleSeconds: TimeInterval = 0.25

  static var sessionPrefix: String {
    let bundleId = Bundle.main.bundleIdentifier ?? "studio.yourtechbud.raphael"
    return "\(bundleId).bgtransfer."
  }

  static func ownsSessionIdentifier(_ identifier: String) -> Bool {
    identifier.hasPrefix(sessionPrefix)
  }

  static func jobId(fromSessionIdentifier identifier: String) -> String? {
    guard identifier.hasPrefix(sessionPrefix) else { return nil }
    let suffix = String(identifier.dropFirst(sessionPrefix.count))
    return suffix.isEmpty ? nil : suffix
  }

  private let queue: OperationQueue = {
    let q = OperationQueue()
    q.maxConcurrentOperationCount = 1
    q.name = "studio.yourtechbud.raphael.bgtransfer.engine"
    return q
  }()

  private let sessionLock = NSLock()
  private var sessions: [String: URLSession] = [:]
  private var entries: [String: JournalEntry] = [:]
  private var responseBodies: [String: Data] = [:]
  private var metricsBytesSent: [String: Int64] = [:]
  private var activeFinalFastTasks: [String: URLSessionTask] = [:]
  private var lastProgressEmit: [String: TimeInterval] = [:]
  private var reconcilingJobs: Set<String> = []
  private var reconcileAgainJobs: Set<String> = []
  private var startedUploads: [String: Set<String>] = [:]
  private var startedFinalAttempts: [String: Int] = [:]

  // Accessed only on main queue
  private var systemCompletionHandlers: [String: () -> Void] = [:]
  private var graceTasks: [String: UIBackgroundTaskIdentifier] = [:]

  private let noRedirectDelegate = NoRedirectSessionDelegate()
  private lazy var foregroundSession: URLSession = {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 120
    return URLSession(configuration: config, delegate: noRedirectDelegate, delegateQueue: queue)
  }()

  var onChangeCallback: (([String: Any]) -> Void)?

  private var documentsDir: URL {
    FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
  }

  private var stagingRootDir: URL {
    documentsDir.appendingPathComponent("raphael-staging", isDirectory: true)
  }

  private var journalDir: URL {
    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return appSupport.appendingPathComponent("raphael-background-transfer", isDirectory: true)
  }

  override init() {
    super.init()
    ensureDirectoriesExcludedFromBackup()
    loadAllEntries()
  }

  private func uploadCutoffSeconds() -> TimeInterval {
    #if targetEnvironment(simulator)
    let override = UserDefaults.standard.double(forKey: "RaphaelBgTransferIosUploadCutoffSeconds")
    if override > 0 {
      return override
    }
    #endif
    return Self.defaultIosUploadCutoffSeconds
  }

  private func excludeFromBackup(_ url: URL) {
    var target = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? target.setResourceValues(values)
  }

  private func ensureDirectoriesExcludedFromBackup() {
    let fm = FileManager.default
    try? fm.createDirectory(at: journalDir, withIntermediateDirectories: true)
    excludeFromBackup(journalDir)
    if fm.fileExists(atPath: stagingRootDir.path) {
      excludeFromBackup(stagingRootDir)
    }
  }

  private func journalURL(for jobId: String) -> URL {
    let safe = jobId.replacingOccurrences(of: "/", with: "_")
    return journalDir.appendingPathComponent("job-\(safe).json")
  }

  private func finalBodyURL(for jobId: String) -> URL {
    let safe = jobId.replacingOccurrences(of: "/", with: "_")
    return journalDir.appendingPathComponent("final-\(safe).json")
  }

  private func resolveStagedFileURL(stagingKey: String) -> URL? {
    let parts = stagingKey.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 2 else { return nil }
    let idPart = String(parts[0])
    let namePart = String(parts[1])
    guard !idPart.isEmpty, !namePart.isEmpty, idPart != ".", idPart != "..", namePart != ".", namePart != ".." else {
      return nil
    }
    if FileManager.default.fileExists(atPath: stagingRootDir.path) {
      excludeFromBackup(stagingRootDir)
    }
    return stagingRootDir.appendingPathComponent(idPart, isDirectory: true).appendingPathComponent(namePart)
  }

  private func loadAllEntries() {
    let fm = FileManager.default
    guard let files = try? fm.contentsOfDirectory(at: journalDir, includingPropertiesForKeys: nil) else {
      return
    }
    for url in files where url.lastPathComponent.hasPrefix("job-") && url.pathExtension == "json" {
      if let data = try? Data(contentsOf: url),
         let entry = try? JSONDecoder().decode(JournalEntry.self, from: data) {
        entries[entry.spec.jobId] = entry
      }
    }
  }

  private func persist(_ entry: JournalEntry) throws {
    let fm = FileManager.default
    try fm.createDirectory(at: journalDir, withIntermediateDirectories: true)
    excludeFromBackup(journalDir)
    let url = journalURL(for: entry.spec.jobId)
    let data = try JSONEncoder().encode(entry)
    try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    excludeFromBackup(url)
    entries[entry.spec.jobId] = entry
  }

  /// Best-effort persistence for terminal transitions or progress flags in completion handlers:
  /// always updates in-memory state so a full disk never causes a finished/cancelled job to keep running.
  private func persistBestEffort(_ entry: JournalEntry) {
    do {
      try persist(entry)
    } catch {
      entries[entry.spec.jobId] = entry
    }
  }

  private func removeJournalFiles(for jobId: String) {
    let fm = FileManager.default
    try? fm.removeItem(at: journalURL(for: jobId))
    try? fm.removeItem(at: finalBodyURL(for: jobId))
  }

  private func emitUpdated(_ jobId: String) {
    let payload: [String: Any] = ["kind": "updated", "jobId": jobId]
    DispatchQueue.main.async { [weak self] in
      self?.onChangeCallback?(payload)
    }
  }

  private func emitProgress(jobId: String, fileId: String, bytesSent: Int64, totalBytes: Int64) {
    let key = "\(jobId)|\(fileId)"
    let now = Date().timeIntervalSinceReferenceDate
    if bytesSent < totalBytes, let prev = lastProgressEmit[key], now - prev < Self.progressThrottleSeconds {
      return
    }
    lastProgressEmit[key] = now
    let payload: [String: Any] = [
      "kind": "progress",
      "jobId": jobId,
      "fileId": fileId,
      "bytesSent": bytesSent,
      "totalBytes": totalBytes,
    ]
    DispatchQueue.main.async { [weak self] in
      self?.onChangeCallback?(payload)
    }
  }

  // MARK: - Session Management

  private func backgroundSession(for jobId: String) -> URLSession {
    sessionLock.lock()
    defer { sessionLock.unlock() }
    if let existing = sessions[jobId] {
      return existing
    }
    let identifier = "\(Self.sessionPrefix)\(jobId)"
    let config = URLSessionConfiguration.background(withIdentifier: identifier)
    config.sessionSendsLaunchEvents = true
    config.isDiscretionary = false
    config.timeoutIntervalForResource = uploadCutoffSeconds()
    let session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
    sessions[jobId] = session
    return session
  }

  private func invalidateSession(for jobId: String, cancelTasks: Bool) {
    sessionLock.lock()
    let session = sessions.removeValue(forKey: jobId)
    sessionLock.unlock()
    if let session {
      if cancelTasks {
        session.invalidateAndCancel()
      } else {
        session.finishTasksAndInvalidate()
      }
    }
    if let fastTask = activeFinalFastTasks.removeValue(forKey: jobId) {
      fastTask.cancel()
    }
    startedUploads.removeValue(forKey: jobId)
    startedFinalAttempts.removeValue(forKey: jobId)
    reconcilingJobs.remove(jobId)
    reconcileAgainJobs.remove(jobId)
  }

  // MARK: - Public API (called from Module & AppDelegate)

  func handleBackgroundSession(identifier: String, completionHandler: @escaping () -> Void) {
    DispatchQueue.main.async {
      self.systemCompletionHandlers[identifier] = completionHandler
    }
    if let jobId = Self.jobId(fromSessionIdentifier: identifier) {
      _ = backgroundSession(for: jobId)
    } else {
      DispatchQueue.main.async {
        self.systemCompletionHandlers.removeValue(forKey: identifier)?()
      }
    }
  }

  func setCredential(endpoint: String, apiKey: String, completion: @escaping (Error?) -> Void) {
    queue.addOperation { [self] in
      do {
        try CredentialStore.set(endpoint: endpoint, apiKey: apiKey)
        resumePendingOnQueue()
        completion(nil)
      } catch {
        completion(error)
      }
    }
  }

  func clearCredential(completion: @escaping () -> Void) {
    queue.addOperation {
      CredentialStore.clear()
      completion()
    }
  }

  func enqueue(jobJson: String, completion: @escaping (Error?) -> Void) {
    queue.addOperation { [self] in
      guard let data = jobJson.data(using: .utf8),
            let spec = try? JSONDecoder().decode(FrozenJobSpec.self, from: data) else {
        completion(NSError(domain: "RaphaelBackgroundTransfer", code: 1, userInfo: [
          NSLocalizedDescriptionKey: "Invalid frozen job payload."
        ]))
        return
      }
      if entries[spec.jobId] != nil {
        // Idempotent by jobId; already durable.
        scheduleJobOnQueue(spec.jobId)
        completion(nil)
        return
      }
      var initialUploads: [String: Int] = [:]
      for f in spec.files {
        if let uid = f.uploadId {
          initialUploads[f.id] = uid
        }
      }
      let entry = JournalEntry(
        spec: spec,
        uploads: initialUploads,
        attempts: [:],
        sawBytesSent: [:],
        finalMayHaveBeenSent: false,
        finalAttempt: 0,
        cancelled: false,
        result: nil
      )
      do {
        try persist(entry)
      } catch {
        completion(error)
        return
      }
      scheduleJobOnQueue(spec.jobId)
      completion(nil)
    }
  }

  func cancel(jobId: String, completion: @escaping () -> Void) {
    queue.addOperation { [self] in
      guard var entry = entries[jobId] else {
        completion()
        return
      }
      if entry.result != nil {
        completion()
        return
      }
      entry.cancelled = true
      entry.result = .cancelled()
      persistBestEffort(entry)
      invalidateSession(for: jobId, cancelTasks: true)
      try? FileManager.default.removeItem(at: finalBodyURL(for: jobId))
      emitUpdated(jobId)
      completion()
    }
  }

  func jobsJson(completion: @escaping (String) -> Void) {
    queue.addOperation { [self] in
      let projections: [[String: Any]] = entries.values.map { entry in
        var dict: [String: Any] = [
          "jobId": entry.spec.jobId,
          "uploads": entry.uploads,
          "finalMayHaveBeenSent": entry.finalMayHaveBeenSent,
        ]
        if let res = entry.result {
          var resDict: [String: Any] = ["kind": res.kind]
          switch res.kind {
          case "answered":
            resDict["fileId"] = res.fileId ?? NSNull()
            resDict["status"] = res.status ?? 0
            resDict["body"] = res.body ?? ""
          case "failed":
            resDict["fileId"] = res.fileId ?? NSNull()
            resDict["bytesSent"] = res.bytesSent ?? false
          case "missing_local":
            resDict["fileId"] = res.fileId ?? ""
          default:
            break
          }
          dict["result"] = resDict
        } else {
          dict["result"] = NSNull()
        }
        return dict
      }
      if let data = try? JSONSerialization.data(withJSONObject: projections, options: []),
         let str = String(data: data, encoding: .utf8) {
        completion(str)
      } else {
        completion("[]")
      }
    }
  }

  func acknowledge(jobId: String, completion: @escaping () -> Void) {
    queue.addOperation { [self] in
      guard let entry = entries[jobId], entry.result != nil else {
        completion()
        return
      }
      entries.removeValue(forKey: jobId)
      removeJournalFiles(for: jobId)
      invalidateSession(for: jobId, cancelTasks: false)
      completion()
    }
  }

  func resume(completion: @escaping () -> Void) {
    queue.addOperation { [self] in
      resumePendingOnQueue()
      completion()
    }
  }

  func beginGracePeriod(name: String, completion: @escaping (String?) -> Void) {
    DispatchQueue.main.async { [self] in
      let token = UUID().uuidString
      var taskId: UIBackgroundTaskIdentifier = .invalid
      taskId = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in
        DispatchQueue.main.async {
          guard let self else { return }
          if let active = self.graceTasks.removeValue(forKey: token), active != .invalid {
            UIApplication.shared.endBackgroundTask(active)
          }
        }
      }
      if taskId == .invalid {
        completion(nil)
      } else {
        graceTasks[token] = taskId
        completion(token)
      }
    }
  }

  func endGracePeriod(token: String, completion: @escaping () -> Void) {
    DispatchQueue.main.async { [self] in
      if let taskId = graceTasks.removeValue(forKey: token), taskId != .invalid {
        UIApplication.shared.endBackgroundTask(taskId)
      }
      completion()
    }
  }

  // MARK: - Scheduling & State Machine (runs on `queue`)

  private func resumePendingOnQueue() {
    for (jobId, entry) in entries where entry.result == nil && !entry.cancelled {
      scheduleJobOnQueue(jobId)
    }
  }

  private func scheduleJobOnQueue(_ jobId: String) {
    guard let entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }
    if reconcilingJobs.contains(jobId) {
      reconcileAgainJobs.insert(jobId)
      return
    }
    reconcilingJobs.insert(jobId)
    let session = backgroundSession(for: jobId)
    session.getAllTasks { [weak self] tasks in
      guard let self else { return }
      self.queue.addOperation {
        self.reconcilingJobs.remove(jobId)
        self.reconcileJobTasksOnQueue(jobId, activeTasks: tasks)
        if self.reconcileAgainJobs.remove(jobId) != nil {
          self.scheduleJobOnQueue(jobId)
        }
      }
    }
  }

  private func reconcileJobTasksOnQueue(_ jobId: String, activeTasks: [URLSessionTask]) {
    guard let entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }

    // Treat .completed tasks as still present too, because an upload that finished while the
    // app was dead may not have had its delegate completion delivered yet.
    let presentDescriptions = Set(
      activeTasks
        .filter { $0.state == .running || $0.state == .suspended || $0.state == .completed }
        .compactMap { $0.taskDescription }
    )
    let startedForJob = startedUploads[jobId] ?? []

    let missingFiles = entry.spec.files.filter { entry.uploads[$0.id] == nil }
    if !missingFiles.isEmpty {
      for fileSpec in missingFiles {
        let prefix = "\(jobId)|u|\(fileSpec.id)|"
        let alreadyPresent =
          startedForJob.contains(fileSpec.id) || presentDescriptions.contains { $0.hasPrefix(prefix) }
        if !alreadyPresent {
          enqueueUploadOnQueue(jobId, fileSpec: fileSpec)
        }
      }
      return
    }

    // All files uploaded: ensure final request is running
    let finalPrefix = "\(jobId)|final|"
    let finalPresent =
      startedFinalAttempts[jobId] == entry.finalAttempt && entry.finalAttempt > 0 ||
      presentDescriptions.contains { $0.hasPrefix(finalPrefix) } ||
      activeFinalFastTasks[jobId] != nil
    if !finalPresent {
      sendFinalOnQueue(jobId)
    }
  }

  private func buildRequest(
    urlString: String,
    method: String,
    headers: [String: String],
    jobEndpoint: String
  ) -> URLRequest? {
    guard let apiKey = CredentialStore.matchingApiKey(forJobEndpoint: jobEndpoint, requestUrl: urlString),
          let url = URL(string: urlString) else {
      return nil
    }
    var req = URLRequest(url: url)
    req.httpMethod = method
    for (k, v) in headers {
      if k.lowercased() == "authorization" { continue }
      req.setValue(v, forHTTPHeaderField: k)
    }
    req.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization")
    return req
  }

  private func enqueueUploadOnQueue(_ jobId: String, fileSpec: FrozenJobFileSpec) {
    guard let entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }
    guard let fileURL = resolveStagedFileURL(stagingKey: fileSpec.stagingKey),
          FileManager.default.fileExists(atPath: fileURL.path) else {
      finishJobOnQueue(jobId, result: .missingLocal(fileId: fileSpec.id))
      return
    }
    guard let req = buildRequest(
      urlString: fileSpec.upload.url,
      method: fileSpec.upload.method,
      headers: fileSpec.upload.headers,
      jobEndpoint: entry.spec.endpoint
    ) else {
      // No usable credential for this server: wait without consuming an attempt.
      return
    }
    let attempt = (entry.attempts[fileSpec.id] ?? 0) + 1
    let task = backgroundSession(for: jobId).uploadTask(with: req, fromFile: fileURL)
    task.taskDescription = "\(jobId)|u|\(fileSpec.id)|\(attempt)"
    startedUploads[jobId, default: []].insert(fileSpec.id)
    task.resume()
  }

  private func buildFinalBodyData(for entry: JournalEntry) -> Data? {
    guard let baseData = entry.spec.final.body.data(using: .utf8),
          var obj = (try? JSONSerialization.jsonObject(with: baseData)) as? [String: Any] else {
      return nil
    }
    let uploadIds: [Int] = entry.spec.files.compactMap { entry.uploads[$0.id] }
    guard uploadIds.count == entry.spec.files.count else { return nil }
    if entry.spec.kind == "file" {
      guard let first = uploadIds.first else { return nil }
      obj["upload"] = first
    } else {
      obj["attach"] = uploadIds
    }
    return try? JSONSerialization.data(withJSONObject: obj, options: [])
  }

  private func sendFinalOnQueue(_ jobId: String) {
    guard var entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }
    guard let req = buildRequest(
      urlString: entry.spec.final.url,
      method: entry.spec.final.method,
      headers: entry.spec.final.headers,
      jobEndpoint: entry.spec.endpoint
    ) else {
      // No usable credential: wait without consuming an attempt.
      return
    }
    guard let bodyData = buildFinalBodyData(for: entry) else {
      finishJobOnQueue(jobId, result: .failed(fileId: nil, bytesSent: true))
      return
    }

    let bodyFileURL = finalBodyURL(for: jobId)
    do {
      try bodyData.write(to: bodyFileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      excludeFromBackup(bodyFileURL)
    } catch {
      finishJobOnQueue(jobId, result: .failed(fileId: nil, bytesSent: true))
      return
    }

    // Durably record that the final request may have been sent BEFORE either request leaves.
    // Never send the final request if persisting that flag fails.
    entry.finalMayHaveBeenSent = true
    entry.finalAttempt += 1
    let attempt = entry.finalAttempt
    do {
      try persist(entry)
    } catch {
      try? FileManager.default.removeItem(at: bodyFileURL)
      finishJobOnQueue(jobId, result: .failed(fileId: nil, bytesSent: true))
      return
    }
    startedFinalAttempts[jobId] = attempt
    emitUpdated(jobId)

    // 1. Queue delayed background fallback copy (same requestId).
    let fallbackTask = backgroundSession(for: jobId).uploadTask(with: req, fromFile: bodyFileURL)
    fallbackTask.taskDescription = "\(jobId)|final|\(attempt)"
    fallbackTask.earliestBeginDate = Date().addingTimeInterval(Self.finalFallbackDelaySeconds)
    fallbackTask.resume()

    // 2. Send immediately on the foreground ephemeral session under a background task assertion.
    sendFinalFastPath(jobId: jobId, attempt: attempt, request: req, bodyFileURL: bodyFileURL, fallbackTask: fallbackTask)
  }

  private func sendFinalFastPath(
    jobId: String,
    attempt: Int,
    request: URLRequest,
    bodyFileURL: URL,
    fallbackTask: URLSessionTask
  ) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      var bgId: UIBackgroundTaskIdentifier = .invalid
      let endBg: () -> Void = {
        DispatchQueue.main.async {
          if bgId != .invalid {
            UIApplication.shared.endBackgroundTask(bgId)
            bgId = .invalid
          }
        }
      }
      bgId = UIApplication.shared.beginBackgroundTask(withName: "raphael-final-\(jobId)") {
        endBg()
      }
      let task = self.foregroundSession.uploadTask(with: request, fromFile: bodyFileURL) { [weak self] data, response, error in
        defer { endBg() }
        guard let self else { return }
        self.queue.addOperation {
          self.activeFinalFastTasks.removeValue(forKey: jobId)
          self.handleFinalCompletionOnQueue(
            jobId: jobId,
            attempt: attempt,
            isFastPath: true,
            response: response,
            bodyData: data,
            error: error,
            fallbackTask: fallbackTask
          )
        }
      }
      self.queue.addOperation {
        guard let entry = self.entries[jobId], entry.result == nil, !entry.cancelled, entry.finalAttempt == attempt else {
          task.cancel()
          endBg()
          return
        }
        self.activeFinalFastTasks[jobId] = task
        task.resume()
      }
    }
  }

  private func finishJobOnQueue(_ jobId: String, result: JournalResult) {
    guard var entry = entries[jobId], entry.result == nil else { return }
    entry.result = result
    persistBestEffort(entry)
    try? FileManager.default.removeItem(at: finalBodyURL(for: jobId))
    invalidateSession(for: jobId, cancelTasks: true)
    emitUpdated(jobId)
  }

  // MARK: - URLSessionDataDelegate (runs on `queue`)

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didSendBodyData bytesSent: Int64,
    totalBytesSent: Int64,
    totalBytesExpectedToSend: Int64
  ) {
    guard let desc = task.taskDescription else { return }
    let parts = desc.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
    guard parts.count == 4, parts[1] == "u" else { return }
    let jobId = parts[0]
    let fileId = parts[2]
    if totalBytesSent > 0, var entry = entries[jobId], entry.sawBytesSent[fileId] != true {
      entry.sawBytesSent[fileId] = true
      persistBestEffort(entry)
    }
    emitProgress(jobId: jobId, fileId: fileId, bytesSent: totalBytesSent, totalBytes: totalBytesExpectedToSend)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let desc = dataTask.taskDescription else { return }
    responseBodies[desc, default: Data()].append(data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didFinishCollecting metrics: URLSessionTaskMetrics) {
    guard let desc = task.taskDescription else { return }
    let sent = metrics.transactionMetrics.reduce(Int64(0)) { $0 + $1.countOfRequestBodyBytesSent }
    metricsBytesSent[desc] = sent
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let desc = task.taskDescription else { return }
    let bodyData = responseBodies.removeValue(forKey: desc)
    let collectedSent = metricsBytesSent.removeValue(forKey: desc) ?? 0
    let parts = desc.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
    guard parts.count >= 3 else { return }
    let jobId = parts[0]
    let kind = parts[1]

    if kind == "u", parts.count == 4 {
      let fileId = parts[2]
      handleUploadCompletionOnQueue(
        jobId: jobId,
        fileId: fileId,
        task: task,
        bodyData: bodyData,
        collectedSent: collectedSent,
        error: error
      )
    } else if kind == "final", parts.count == 3, let attempt = Int(parts[2]) {
      handleFinalCompletionOnQueue(
        jobId: jobId,
        attempt: attempt,
        isFastPath: false,
        response: task.response,
        bodyData: bodyData,
        error: error,
        fallbackTask: nil
      )
    }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    guard let identifier = session.configuration.identifier else { return }
    DispatchQueue.main.async {
      self.systemCompletionHandlers.removeValue(forKey: identifier)?()
    }
  }

  func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
    // Also release the system completion handler if invalidation suppresses urlSessionDidFinishEvents.
    guard let identifier = session.configuration.identifier else { return }
    DispatchQueue.main.async {
      self.systemCompletionHandlers.removeValue(forKey: identifier)?()
    }
  }

  // MARK: - Upload & Final Completion Rules

  private func parseUploadId(from data: Data?) -> Int? {
    guard let data,
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let upload = obj["upload"] as? [String: Any],
          let id = upload["id"] as? Int,
          id > 0 else {
      return nil
    }
    return id
  }

  private func parseUploadUnavailableIndex(from body: String) -> Int? {
    guard let data = body.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let err = obj["error"] as? [String: Any],
          let code = err["code"] as? String,
          code == "upload_unavailable" else {
      return nil
    }
    if let details = err["details"] as? [String: Any], let idx = details["index"] as? Int {
      return idx
    }
    return 0
  }

  private func handleUploadCompletionOnQueue(
    jobId: String,
    fileId: String,
    task: URLSessionTask,
    bodyData: Data?,
    collectedSent: Int64,
    error: Error?
  ) {
    guard var entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }
    startedUploads[jobId]?.remove(fileId)
    // Idempotent: ignore duplicate completion for an already-recorded upload.
    if entry.uploads[fileId] != nil { return }

    let anyBytesSent = (entry.sawBytesSent[fileId] == true) || collectedSent > 0 || task.countOfBytesSent > 0

    if let nsErr = error as NSError? {
      if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
        let reason = nsErr.userInfo[NSURLErrorBackgroundTaskCancelledReasonKey] as? Int
        if reason == NSURLErrorCancelledReasonUserForceQuitApplication {
          // User swiped the app away: leave pending for resume() on next launch.
          return
        }
        // Our own cancellation or system cancel: if job is not cancelled, leave for resume.
        return
      }
      if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorTimedOut {
        // iOS timeoutIntervalForResource cutoff expired.
        finishJobOnQueue(jobId, result: .failed(fileId: fileId, bytesSent: anyBytesSent))
        return
      }
      // Other task error reached the app: counts toward 3 attempts.
      recordUploadAttemptFailureOnQueue(jobId: jobId, fileId: fileId, bytesSent: anyBytesSent)
      return
    }

    let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
    let bodyString = bodyData.flatMap { String(data: $0, encoding: .utf8) } ?? ""

    if status == 201, let uploadId = parseUploadId(from: bodyData) {
      entry.uploads[fileId] = uploadId
      entry.attempts[fileId] = 0
      persistBestEffort(entry)
      emitUpdated(jobId)
      if entry.spec.files.allSatisfy({ entry.uploads[$0.id] != nil }) {
        sendFinalOnQueue(jobId)
      }
      return
    }

    // Any 2xx/3xx that isn't a 201 with a readable upload ID (e.g. captive portal), or 5xx/0:
    // counts as a failed attempt.
    if status == 0 || (status >= 200 && status < 400) || status >= 500 {
      recordUploadAttemptFailureOnQueue(jobId: jobId, fileId: fileId, bytesSent: true)
      return
    }

    // Any 4xx refusal ends the job and is journaled for JavaScript with the fileId.
    finishJobOnQueue(jobId, result: .answered(fileId: fileId, status: status, body: bodyString))
  }

  private func recordUploadAttemptFailureOnQueue(jobId: String, fileId: String, bytesSent: Bool) {
    guard var entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }
    let count = (entry.attempts[fileId] ?? 0) + 1
    entry.attempts[fileId] = count
    persistBestEffort(entry)
    if count >= Self.maxAttempts {
      finishJobOnQueue(jobId, result: .failed(fileId: fileId, bytesSent: bytesSent))
    } else if let fileSpec = entry.spec.files.first(where: { $0.id == fileId }) {
      enqueueUploadOnQueue(jobId, fileSpec: fileSpec)
    }
  }

  private func handleFinalCompletionOnQueue(
    jobId: String,
    attempt: Int,
    isFastPath: Bool,
    response: URLResponse?,
    bodyData: Data?,
    error: Error?,
    fallbackTask: URLSessionTask?
  ) {
    guard var entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }
    guard attempt == entry.finalAttempt else { return }

    if let nsErr = error as NSError? {
      if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled {
        if !isFastPath && startedFinalAttempts[jobId] == attempt {
          startedFinalAttempts.removeValue(forKey: jobId)
        }
        let reason = nsErr.userInfo[NSURLErrorBackgroundTaskCancelledReasonKey] as? Int
        if reason == NSURLErrorCancelledReasonUserForceQuitApplication {
          return
        }
        return
      }
      if isFastPath {
        // Fast path failed; let the already-queued background fallback task take over.
        return
      }
      startedFinalAttempts.removeValue(forKey: jobId)
      if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorTimedOut {
        finishJobOnQueue(jobId, result: .failed(fileId: nil, bytesSent: true))
        return
      }
      recordFinalAttemptFailureOnQueue(jobId: jobId)
      return
    }

    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let bodyString = bodyData.flatMap { String(data: $0, encoding: .utf8) } ?? ""

    if status == 0 || status >= 500 {
      if isFastPath {
        // Let the background fallback handle retrying after the delay.
        return
      }
      startedFinalAttempts.removeValue(forKey: jobId)
      recordFinalAttemptFailureOnQueue(jobId: jobId)
      return
    }

    // Cancel the counterpart task now that we have a definitive HTTP status (< 500).
    startedFinalAttempts.removeValue(forKey: jobId)
    fallbackTask?.cancel()
    if let fast = activeFinalFastTasks.removeValue(forKey: jobId) {
      fast.cancel()
    }

    // 409 upload_unavailable: clear that uploadId and re-upload the file.
    if status == 409, let index = parseUploadUnavailableIndex(from: bodyString),
       index >= 0, index < entry.spec.files.count {
      let fileSpec = entry.spec.files[index]
      entry.uploads.removeValue(forKey: fileSpec.id)
      let expiredKey = "expired:\(fileSpec.id)"
      let expiredCount = (entry.attempts[expiredKey] ?? 0) + 1
      entry.attempts[expiredKey] = expiredCount
      persistBestEffort(entry)
      emitUpdated(jobId)
      if expiredCount >= Self.maxAttempts {
        finishJobOnQueue(jobId, result: .failed(fileId: fileSpec.id, bytesSent: true))
      } else {
        enqueueUploadOnQueue(jobId, fileSpec: fileSpec)
      }
      return
    }

    // Any other < 500 status (including 201, 409 request_settled, 409 slug_conflict, 401,
    // or a captive-portal 200/3xx) is journaled as answered for JavaScript to settle/interpret.
    finishJobOnQueue(jobId, result: .answered(fileId: nil, status: status, body: bodyString))
  }

  private func recordFinalAttemptFailureOnQueue(jobId: String) {
    guard var entry = entries[jobId], entry.result == nil, !entry.cancelled else { return }
    let count = (entry.attempts["final"] ?? 0) + 1
    entry.attempts["final"] = count
    persistBestEffort(entry)
    if count >= Self.maxAttempts {
      finishJobOnQueue(jobId, result: .failed(fileId: nil, bytesSent: true))
    } else {
      sendFinalOnQueue(jobId)
    }
  }
}
