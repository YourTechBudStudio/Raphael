# Capture and media

This describes ownership and persistence boundaries, not a screen flow or upload protocol.

## Drafts and placement

Text and voice capture converge on an editable note preview; voice adds transcription before editing. The mobile app persists unsaved content, recordings, and placement choices on-device across restarts. There are no server-side draft notes. Transcription failure leaves the recording available for retry.

Core offers agent-backed parent recommendations separately from creation. The user can select or override an area/project; recommendations never silently replace a manual choice. Save requires a destination, with manual selection or container creation available when recommendations fail or find no match. There is no default inbox.

Explicit Save creates the note through ordinary core operations. Creating an area/project during capture commits independently and survives discarding the note. The stored resource is a note regardless of its capture method.

## Unsent writing

Mobile requires a reachable server. Text drafts, text edits, and attachment removals the server has not accepted stay on-device and are retried in-app; those that need the person, such as refusals and text revision conflicts, appear in Unfinished, where a conflict is resolved by keeping either version.

## Files and attachments

File resources, stored bytes, derived previews, and deletion semantics are defined in [ADR 0008](../adrs/0008-file-resources-and-stored-bytes.md). On mobile, files travel independently of text edits on existing notes, so attaching or removing a file never blocks or conflicts with typing; only a new note sends its files together with its text.

Files added to a new draft, a saved note, or an area or project are staged on-device and handed off to background uploads so transfers and their final creates finish even when the app is backgrounded or killed. Draft files wait until Save; files for saved notes and containers upload right away. Local copies are released only after the create lands, failed transfers surface in Unfinished, and uploads collected by the server before linking are re-uploaded from local copies.

File identity is independent of its original filename. Preserve filename and media type so downloaded content remains usable; entity retrieval supplies file metadata, while content is downloaded on demand. Clients open downloaded files with the platform's own handling rather than an in-app viewer, and edits made elsewhere do not sync back.

Sharing files to Raphael from another app opens a new capture draft with those files attached. It does not save a note.
