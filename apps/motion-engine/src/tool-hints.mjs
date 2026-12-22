// Historical names are diagnostics only. The old call shape and grants are
// incompatible, so never alias a legacy write to a current tool.
const legacy = new Map([
  ['project_inspect','tools --compact for capabilities or inspect_media for a movie'],
  ['project_configure','the documented arguments for each operation'],
  ['production_plan','research_and_script'],
  ['production_gate','the audit result of compose_scenes'],
  ['web_capture','capture_web'],
  ['desktop_capture','export_shotlist, then record locally in ClickCapture'],
  ['scene_upsert','compose_scenes'],
  ['media_assets','inspect_media or edit_media'],
  ['voice_produce','voice_and_captions'],
  ['inspect_visuals','inspect_media'],
  ['render_deliverable','render_master'],
  ['cover_studio','a separate cover workflow (no equivalent tool)'],
]);

export function legacyHint(name) {
  return legacy.has(name)
    ? 'Legacy ClickVideo tool "' + name + '" is unavailable. See ' + legacy.get(name) +
      '. Check tools/list or tools --compact before retrying. No action was taken.'
    : '';
}
