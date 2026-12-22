# Local MP4 evidence and drafts

Use `inventory` with the inspection grant described below for streams, coded and display dimensions and the original digest. It sends zero images. Request `locate` with integer `timeMs` to query presentation time. A null frame indicates missing coverage. Use upright coordinates for focus.

For local block differences request `evidence`. It scans at 5 Hz and returns at most six candidate windows per page. Filter overlapping source intervals with `startMs,endMs`. Reuse `version` and the same filter with `offset:nextOffset`, or send `version,observationId` to see one normalized region. A null next offset ends pagination. Cache lifetime is one live inspection task. The CLI rebuilds per call. No image budget is spent. The task grant and source digest are still required by MCP. Use `timing` separately for actual retained input events.

~~~powershell
$cli = 'apps/motion-engine/src/cli.mjs'
$page = node $cli inspect-media --file phone.mp4 --action evidence | ConvertFrom-Json
if ($page.candidates.Count) {
  node $cli inspect-media --file phone.mp4 --action evidence --version $page.version --id $page.candidates[0].id
}
~~~

For editing, supply `videoSha256` from the inventory and an absolute numeric `audioStream` (or `"mute"`) on `propose`, `cut` or `patch`. Multiple audio tracks require a choice. For an uncut export, commit a choice first using `select` with both fields and `baseRevision`. Review the returned stream decisions. `render` and `export` use saved selections. Undo/redo restores them. Cuts use `outputFps` (default 30). Local patches retain source timestamps. Use a new output path each time.

~~~powershell
$cli = 'apps/motion-engine/src/cli.mjs'
$info = node $cli inspect-media --file phone.mp4 --action inventory | ConvertFrom-Json
node $cli inspect-media --file phone.mp4 --action locate --time-ms 1000
# Example for a fresh workspace with video 0 and audio 1 and 2
node $cli edit-media --file phone.mp4 --workspace work --action select --revision 0 --digest $info.inventory.assetDigest --audio 2
node $cli edit-media --file phone.mp4 --workspace work --action export --out work/selected.mp4
~~~

Ask the host to launch one MCP process for the approved task. The host supplies a JSON object in `CLICKMOTION_INSPECTION_GRANT` with a unique `taskId`, `recipient` matching the launcher’s client name, `workspaceDir`, `assetPath`, `assetDigest` (SHA-256 hex), numeric `expiresAt` (Unix milliseconds), `allowImages` and integer `maxImageCalls`. One process grants access to one complete file. Use a trimmed local copy for a narrower selection. Never reuse a grant for another launch. The project records consumed image counts and revocation across restarts. This scope governs inspect_media only.

For an approved client with vision, call `inspect_media` using the task and workspace supplied by the host.

~~~json
{"action":"overview","taskId":"demo-1","workspaceDir":"./demo","clientCapabilities":{"vision":true},"authScope":{"allowed":true,"allowImages":true}}
~~~

Review the returned times and unpictured observations. Request a detail only if needed. When denied, stop image requests. Use `authScope.revoked: true` to stop further inspection in this session.

Call `edit_media` with a local MP4 and an isolated project directory. Read `state` first, then use its revision to propose cuts. Review the rendered draft before applying. A change to the original file starts a separate history for that version.

~~~json
{"action":"propose","workspaceDir":"./demo","assetPath":"./source.mp4","baseRevision":0,"clips":[{"startMs":200,"endMs":1400}]}
~~~

## Review a delivered Capture MP4

The optional companion has the full movie name plus `.timing.json`. For MCP the host must approve both files and add `timingDigest` (the companion SHA-256 hex) to the process grant. This permission cannot be supplied in a tool call. Use a fresh task for a revised pair. The request uses the same task, workspace and `authScope.allowed` as overview. It needs no vision or image budget.

To check an approved pair directly in the local CLI, run `node apps/motion-engine/src/cli.mjs inspect-media --action timing --file demo.mp4`. Each page has up to six timestamps per list in **output milliseconds**. Pass `--offset` with the previous `nextOffset` until null if needed. Pass `--click 3` for the third retained action. Request the equivalent MCP fields `offset` or `clickNumber`. Treat `needs-review` as unknown. For a mismatch, ask for the corresponding exported pair. Ordinary MP4s without an index still support overview and authorized detail. Do not request a raw package as fallback.

For human review, run `node apps/motion-engine/src/cli.mjs review --timing --video demo.mp4` locally with the approved pair. The adjacent HTML contains the complete output markers. Keep it alongside the same movie. Use a new HTML name in the same directory with `--out` if a review already exists. Select a timestamp, check the result, then drag a box and copy the brief before closing. The brief identifies the movie by digest. Validate that digest again before applying any changes.

## Replacing a recorded shot

Send `selectedShotIds` to `export_shotlist`. Give the returned task file to Capture. Leave the main shotlist in place. After a recording has been accepted in Capture, call `compose_scenes` with `action: "preview_take"`, `workspaceDir`, `shotId` and `takeShotlistPath`. Review its proposed timeline with `render_master` in preview mode. Reject by discarding the proposal. To apply, send the same parameters with `action: "apply_take"` and the exact `baseRevision` and `assetDigest` from preview. To restore the previous take, use `action: "revert_take"`, `shotId`, `workspaceDir` and the current `baseRevision`. The CLI accepts the same JSON via `compose --input`. Render from the saved timeline. A full composition reuses adopted versions when the original shot bindings and durations still match.

For a short take preview add `compact: true`. Inspect the returned shot, duration delta and revision before asking for the full timeline. `redo_take` takes the same arguments as `revert_take` and revalidates the saved media. An intervening accepted replacement clears that shot's redo chain. Stop on locked timing, stale media or a failed privacy check.

## Local changes to delivered MP4

Use `edit_media` with the same workspace and movie throughout. Get `state` for revision, source digest and locks. Use the approved review brief or a previously authorized output timestamp. No new inspection grant is implied. Keep unrequested ranges and the original soundtrack intact.

- Send `action: "patch"`, `baseRevision`, and either the exact `brief` with a zero-based `noteIndex` or `videoSha256` with a structured `patch`. Use `kind` of `hold`, `focus` or `replace`, and integer `durationMs`. Omit `startMs` for a note. Focus uses its normalized `bbox`. Replacement requires an approved flattened MP4, `replacementPath`, `replacementSha256` and optional `inMs`.
- Review `change`, then use `render` with its `draftId` and a new MP4 output. Review visible subtitles and masked areas, especially on a replacement. A hold freezes the picture within its interval. Never interpret it as extending narration.
- Use `apply` only for the selected version or `reject` to discard it. Pass `expectedRevision`. Use `undo`, `redo` and `export` on the same workspace. Refresh state after a conflict. Never remove protection to force an edit through.
