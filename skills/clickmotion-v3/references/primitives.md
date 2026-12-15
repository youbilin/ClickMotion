# Seven scene primitives

Use this array as `segments` in `research_and_script`. Times are milliseconds relative to each shot except for the plotted lane clock. Choose durations of at least 800 ms. The short example uses illustrative timings. Replace them with measured values and replace the example command, output and code with verified evidence before publication. Bind the screen shot to real media.

~~~json
[
  {
    "id": "question",
    "primitive": "editorial-statement",
    "durationMs": 1800,
    "narration": "Which step took the most time?",
    "props": {"statement":"Where did the time go?"}
  },
  {
    "id": "screen",
    "primitive": "cvcap-stage",
    "durationMs": 4000,
    "carryOver": {"fromSegmentId":"question","mechanism":"hard-contrast-cut","anchor":"Export"},
    "desktopShot": {
      "shotId": "export",
      "title": "Export a sample",
      "appHint": "Demo",
      "captureMode": "window",
      "durationTargetSec": 4,
      "steps": ["Click Export","Wait for the result"],
      "expectedEndState": "Result is readable"
    },
    "props": {"zoomScale":2.2,"zoomWindow":{"startMs":400,"endMs":3100}}
  },
  {
    "id": "graph",
    "primitive": "continuous-canvas",
    "durationMs": 2400,
    "carryOver": {"fromSegmentId":"screen","mechanism":"depth-tilt-bridge","anchor":"export pipeline"},
    "props": {
      "layout": {"engine":"elk","direction":"RIGHT","nodeSpacing":64,"layerSpacing":120},
      "nodes": [
        {"id":"read","label":"Read"},
        {"id":"enc","label":"encode","sharedId":"worker","accent":true,"appearAtMs":480}
      ],
      "edges": [{"from":"read","to":"enc","appearAtMs":340,"pulse":true}],
      "cameraSteps": [{"atMs":0,"fitAll":true},{"atMs":1500,"focusNodeId":"enc","zoom":1.2}]
    }
  },
  {
    "id": "source",
    "primitive": "code-magic-move",
    "durationMs": 2500,
    "carryOver": {"fromSegmentId":"graph","mechanism":"token-morph","anchor":"encode","transitionMs":480},
    "props": {
      "lang": "typescript",
      "sharedTokens": {"encode":"worker"},
      "steps": [
        {"atMs":0,"code":"const bytes = encode(frame);","activeLine":1},
        {
          "atMs": 1200,
          "code": "const bytes = encode(frame);\nwrite(bytes);",
          "focusLines": [2],
          "transitionMs": 450
        }
      ]
    }
  },
  {
    "id": "trace",
    "primitive": "terminal-trace",
    "durationMs": 2000,
    "carryOver": {"fromSegmentId":"source","mechanism":"trace-continuation","anchor":"write"},
    "props": {
      "command": "node sample.mjs",
      "typeDurationMs": 700,
      "lines": [{"atMs":900,"text":"Sample written","highlight":true}]
    }
  },
  {
    "id": "cost",
    "primitive": "benchmark-motion",
    "durationMs": 2400,
    "carryOver": {"fromSegmentId":"trace","mechanism":"hard-contrast-cut","anchor":"elapsed time"},
    "props": {
      "title": "Illustrative timings",
      "chartType": "bar",
      "unit": "ms",
      "scale": "linear",
      "series": [{"id":"read","label":"Read","value":4},{"id":"enc","label":"Encode","value":8,"accent":true}]
    }
  },
  {
    "id": "timing",
    "primitive": "sequence-lane",
    "durationMs": 2400,
    "carryOver": {"fromSegmentId":"cost","mechanism":"camera-pan","anchor":"timings"},
    "props": {
      "title": "Illustrative schedule",
      "timeRangeMs": [0,15],
      "lanes": [{"id":"reader","label":"Reader"},{"id":"encoder","label":"Encoder"}],
      "events": [
        {"kind":"block","lane":"reader","atMs":0,"durationMs":4,"label":"Read"},
        {
          "kind": "packet",
          "fromLane": "reader",
          "toLane": "encoder",
          "atMs": 4,
          "durationMs": 1,
          "label": "Send"
        },
        {"kind":"block","lane":"encoder","atMs":5,"durationMs":8,"label":"Encode","highlight":true}
      ]
    }
  }
]
~~~

## Timing and layout choices

- **Continuity.** Choose `camera-pan`, `zoom-dive`, `depth-tilt-bridge`, `token-morph`, `trace-continuation` or `hard-contrast-cut`. The entry window defaults to 360 ms and is capped at the shot duration. Use `transitionMs: 0` or a hard cut for instant switching. For an element bridge, connect a canvas node's `sharedId`, an editorial shot's `props.sharedId` or a unique visible code token in `props.sharedTokens`. Both sides must resolve to the same ID. Graph IDs alone control layout. Late incoming nodes, clipped tokens and ambiguous matches stay in the background. Check the midpoint as well as both endpoints.
- **Statement.** Use one short `statement` or a pair of `metricBefore` and `metricAfter` values. A statement below the pair is optional.
- **Capture.** Set `cvcapPaths.export` to the package directory or use a completed shotlist. For web evidence replace `desktopShot` with `webCapture: {"shotId":"export"}` and supply `webCaptures.export`. When needed provide `focusBbox` in normalized source `x,y,w,h`, `playbackRate` or `tiltBridge` with `startMs` and `nodes`. Use `props.renderQuality: "lossless"` for small interface text.
- **Canvas.** Keep identical layout settings across related shots for joint placement. The bundled `linear-spine` fallback also supports `DOWN`. For explicit `manual` layout give every node `x,y`. Set `group` to focus with `focusGroupId`. Optional `radius`, `sublabel`, `highlightAtMs`, `morphTo` with `morphAtMs` and `morphDurationMs` control node appearance. Edges can have `label` and `accent`. Camera focus takes world bounds into account and may cap requested zoom. Inspect `props.layoutEngine` in the timeline for the chosen automatic engine.
- **Code.** Pass plain `code` or ordered `steps`. Each step may have `title`, one-based `activeLine` or `focusLines` and an internal `transitionMs`. Composition supplies highlighted tokens. Check exact token boundaries in the timeline if a name fails to bridge.
- **Terminal.** Use observed command and output text. Optional `badge` and `error` apply per line. Only the last nine visible lines are retained.
- **Benchmark.** Each series entry needs a unique `id`, `label` and nonnegative numeric `value`. Log scales require positive values. Choose `bar`, `line` or `speedup-ruler`. The ruler divides values by positive `baselineValue`, so use a higher-is-better metric. Optionally add `baselineLabel`, `revealStepMs` or per-entry `badge` and `muted`.
- **Lanes.** Keep each positive-duration event inside `timeRangeMs`. Use one valid lane for a block, two distinct valid lanes for a packet. The clock reaches its end at 90% of shot duration.
