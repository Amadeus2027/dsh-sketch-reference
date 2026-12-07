// RGB displacement field for a rounded lens. R/G are horizontal/vertical
// normals around the rim, fading back to neutral in the centre.
const rimMap = 'data:image/png;base64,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';
const svgNS = 'http://www.w3.org/2000/svg';

export function mountGlassOptics(doc = document) {
 const svg = doc.createElementNS(svgNS, 'svg');
 svg.setAttribute('width', '0');
 svg.setAttribute('height', '0');
 svg.setAttribute('aria-hidden', 'true');
 svg.style.position = 'absolute';
 svg.style.pointerEvents = 'none';

 const filter = doc.createElementNS(svgNS, 'filter');
 filter.id = 'dsh-sketch-glass-rim';
 filter.setAttribute('x', '0');
 filter.setAttribute('y', '0');
 filter.setAttribute('width', '1');
 filter.setAttribute('height', '1');
 filter.setAttribute('primitiveUnits', 'objectBoundingBox');
 filter.setAttribute('color-interpolation-filters', 'sRGB');

 const map = doc.createElementNS(svgNS, 'feImage');
 map.setAttribute('href', rimMap);
 map.setAttribute('width', '1');
 map.setAttribute('height', '1');
 map.setAttribute('preserveAspectRatio', 'none');
 map.setAttribute('result', 'rim');

 const displacement = doc.createElementNS(svgNS, 'feDisplacementMap');
 displacement.setAttribute('in', 'SourceGraphic');
 displacement.setAttribute('in2', 'rim');
 displacement.setAttribute('scale', '.23');
 displacement.setAttribute('xChannelSelector', 'R');
 displacement.setAttribute('yChannelSelector', 'G');

 filter.append(map, displacement);
 const defs = doc.createElementNS(svgNS, 'defs');
 defs.append(filter);
 svg.append(defs);
 doc.body.append(svg);
 return () => svg.remove();
}
