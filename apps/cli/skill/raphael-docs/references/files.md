# Files

A file is a stored document or image, kept as uploaded. It is an item of its own, with a title, description and tags, and lives in an area, a project or a note. A note holds only files.

## Choose how to keep it

- Keep a document or image the user will want back as a file, not only as a link and excerpt. For material that stays current at its source, store the link instead ([Capture](capture.md)).
- Attach it to the note it supports, so the note says why it matters and the file moves and archives with it. Use `raphael file add` only for a file that stands on its own in an area or project, such as a rate card that serves the whole client.
- Search does not read file contents. Describe the file, and put what the user will look for in the note that holds it.
- A file's title and slug come from its file name. When the name says nothing, rename it with `update --title` or `--slug`.

## Change a note's files

- `--attach <file>` on create or update adds files, and `--remove-attachment <id>` permanently deletes one—unlike `archive`, it cannot be undone with `restore`, so confirm when the user did not explicitly ask to remove it. Neither advances the note's revision unless the note's own fields also change.
- Getting a note lists its files under `attachments`, and the note's revision does not change when its files are added, removed, renamed, moved or archived. Read the note again before relying on that list.
- A file's contents cannot be edited. To replace a note attachment with a new version of the same name, pass `--remove-attachment <id>` and `--attach <file>` in one update; deletion frees the slug first. For a standalone file in an area or project, archive keeps the old slug reserved, so change the old file's slug first (for example to `contract-v1.pdf`) before archiving it and adding the new file.

## Read a file

- Get the note for its file ids, then save the bytes with `raphael file get <path|id>`. It writes under the file's original name in the current directory; `--output <path>` picks another place, and `--output -` sends the bytes to standard output for a tool that reads them.
- It refuses to overwrite an existing file. Use `--force` only when the user agrees to replace what is there.

## Recover

- When a create or update with `--attach` is refused, the failure lists the uploads it did not link. Fix the cause and retry soon with `--attach-upload <id>` instead of uploading again; unlinked uploads expire.
- `upload_unavailable` (exit 4) means that upload is gone: attach that file again with `--attach`.
- After exit 7 no uploads are listed, because the write may have linked them. Read the note before retrying ([Recover](recover.md)).

## Commands

```sh
raphael create resource.note /work/client-x/signed-contract --title 'Signed contract' --description 'Countersigned on 12 March.' --attach ./contract.pdf --json
raphael update --id 42 --revision 3 --attach ./diagram-v2.png --remove-attachment 57 --json
raphael file add /work/client-x ./rate-card.pdf --description 'Agreed day rates for 2027.' --json
raphael file get --id 57 --output ./contract.pdf
```

Tell the user the path of each file you stored or saved. Details: `raphael help file`, `raphael help create`, `raphael help update`.
