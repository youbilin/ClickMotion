# Local MP4 evidence and drafts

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

## Replacing a recorded shot

Send `selectedShotIds` to `export_shotlist`. Give the returned task file to Capture. Leave the main shotlist in place. After a recording has been accepted in Capture, call `compose_scenes` with `action: "preview_take"`, `workspaceDir`, `shotId` and `takeShotlistPath`. Review its proposed timeline with `render_master` in preview mode. Reject by discarding the proposal. To apply, send the same parameters with `action: "apply_take"` and the exact `baseRevision` and `assetDigest` from preview. To restore the previous take, use `action: "revert_take"`, `shotId`, `workspaceDir` and the current `baseRevision`. The CLI accepts the same JSON via `compose --input`. Render from the saved timeline. A full composition reuses adopted versions when the original shot bindings and durations still match.
