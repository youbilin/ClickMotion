import { createCanvas } from '@napi-rs/canvas';

function measureNodes(nodes) {
  const ctx = createCanvas(1, 1).getContext('2d');
  const measure = (label, size) => {
    ctx.font = `600 ${size}px sans-serif`;
    return ctx.measureText(label || '').width;
  };
  return nodes.map((n) => {
    const radius = n.radius || 48;
    const width = Math.max(radius * 2, measure(n.label, 22), measure(n.sublabel, 16)) + 24;
    return { id: n.id, width, height: radius * 2 + (n.sublabel ? 80 : 12), group: n.group };
  });
}

async function position(nodes, edges, layout) {
  const { direction = 'RIGHT', nodeSpacing = 64, layerSpacing = 120 } = layout;
  const boxes = measureNodes(nodes);
  const positions = new Map();
  if (layout.engine !== 'linear-spine') {
    let ELK;
    try {
      ({ default: ELK } = await import('elkjs/lib/elk.bundled.js'));
    } catch (err) {
      if (err.code !== 'ERR_MODULE_NOT_FOUND') throw err;
    }
    if (ELK) {
      const children = [];
      const groups = new Map();
      for (const { group, ...box } of boxes) {
        if (!group) children.push(box);
        else {
          if (!groups.has(group)) {
            const parent = { id: 'group:' + group, children: [] };
            groups.set(group, parent);
            children.push(parent);
          }
          groups.get(group).children.push(box);
        }
      }
      const graph = await new ELK().layout({
        id: 'layout:root', children,
        layoutOptions: {
          'elk.algorithm': 'layered', 'elk.direction': direction,
          'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
          'elk.spacing.nodeNode': String(nodeSpacing),
          'elk.layered.spacing.nodeNodeBetweenLayers': String(layerSpacing),
        },
        edges: edges.map(({ from, to }, i) => ({ id: 'edge:' + i, sources: [from], targets: [to] })),
      });
      function collect(parent, x, y) {
        for (const item of parent.children) {
          if (item.children) collect(item, x + item.x, y + item.y);
          else positions.set(item.id, { x: x + item.x + item.width / 2, y: y + item.y + item.height / 2 });
        }
      }
      collect(graph, 0, 0);
      return { positions, boxes, engine: 'elk' };
    }
  }

  const vertical = ['UP', 'DOWN'].includes(direction);
  const sign = ['UP', 'LEFT'].includes(direction) ? -1 : 1;
  let offset = 0;
  for (const box of boxes) {
    const size = vertical ? box.height : box.width;
    const center = sign * (offset + size / 2);
    positions.set(box.id, vertical ? { x: 0, y: center } : { x: center, y: 0 });
    offset += size + layerSpacing;
  }
  return { positions, boxes, engine: 'linear-spine' };
}

function cameraSteps(props, boxes, width, height) {
  const nodes = new Map(props.nodes.map((n) => [n.id, n]));
  const steps = props.cameraSteps?.length ? props.cameraSteps : [{ atMs: 0, fitAll: true }];
  return steps.map(({ atMs = 0, focusNodeId, focusGroupId, padding = 72, zoom }) => {
    const targets = boxes.filter((b) => nodes.has(b.id) && (!focusNodeId || b.id === focusNodeId)
      && (!focusGroupId || b.group === focusGroupId));
    if (!targets.length) throw new Error('Missing camera target: ' + (focusNodeId || focusGroupId));
    const bounds = (axis, dimension, sign) => targets.map((b) => nodes.get(b.id)[axis] + sign * b[dimension] / 2);
    const left = Math.min(...bounds('x', 'width', -1));
    const right = Math.max(...bounds('x', 'width', 1));
    const top = Math.min(...bounds('y', 'height', -1));
    const bottom = Math.max(...bounds('y', 'height', 1));
    const fit = Math.min(1.6, (width - padding * 2) / (right - left), (height * 0.82 - padding * 2) / (bottom - top));
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    // Keep context visible even when the focus is at one end of the graph.
    let safeZoom = zoom || fit;
    for (const box of boxes) {
      const node = nodes.get(box.id);
      if (!node) continue;
      safeZoom = Math.min(safeZoom,
        (width * 0.5 - 24) / (Math.abs(node.x - x) + box.width * 0.5),
        (height * 0.41 - 24) / (Math.abs(node.y - y) + box.height * 0.5));
    }
    return { atMs, x, y, zoom: Math.max(0.01, safeZoom) };
  });
}

export async function layoutCanvases(timeline) {
  const groups = new Map();
  for (const { primitive, props } of timeline.segments) {
    if (primitive !== 'continuous-canvas' || !props.nodes?.length) continue;
    const layout = props.layout || {};
    const manual = props.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y));
    if (manual && (!layout.engine || layout.engine === 'manual')) {
      if (props.cameraSteps?.length) props.cameraKeyframes = cameraSteps(props, measureNodes(props.nodes), timeline.width, timeline.height);
      continue;
    }
    if (layout.engine === 'manual') throw new Error('Manual canvas nodes require x and y.');
    const key = JSON.stringify(layout);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(props);
  }

  // Solve the union once so revealing a late node cannot move earlier ones.
  for (const scenes of groups.values()) {
    const nodes = new Map();
    const edges = new Map();
    for (const props of scenes) {
      for (const n of props.nodes) nodes.set(n.id, n);
      for (const e of props.edges || []) edges.set(JSON.stringify([e.from, e.to]), e);
    }
    const { positions, boxes, engine } = await position([...nodes.values()], [...edges.values()], scenes[0].layout || {});
    for (const props of scenes) {
      props.nodes = props.nodes.map((n) => ({ ...n, ...positions.get(n.id) }));
      props.layoutEngine = engine;
      props.cameraKeyframes = cameraSteps(props, boxes, timeline.width, timeline.height);
    }
  }
}
