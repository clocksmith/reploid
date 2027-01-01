# Reploid · Doppler · Doe: JSON diagram and renderer

`diagram.json` is the canonical editable document. It contains nine views:

1. **Ecosystem:** precisely A-B and B-C, with undirected mutual-benefit edges. No A-C relationship is asserted.
2. **Interfaces:** the selected Reploid stack uses Doppler; Doe is an optional WebGPU integration. Opposite arrows explicitly carry results and diagnostics rather than implying reciprocal software imports.
3. **Evolve:** Reploid's runtime loop moves from observed problem to proposal, protected comparison, authorized adoption or rejection, subsequent use, and retained outcomes with rollback.
4. **Improve:** cross-project implementation improvement keeps Reploid, Doppler and Doe changes, releases and recipient adoption separately owned.
5. **Placement:** local and remote invocations place product components inside distinct hosts.
6. **Stream:** a remote whole-request example selects one provider and returns events and results.
7. **Cancel:** request acknowledgement, output stop and settlement are separate events.
8. **Recover:** a lost peer triggers local observation and authorized recovery, without implying remote cleanup.
9. **Adopt:** planned native provider substitution and browser-engine integration remain separate paths.

The product relationships describe **intended architecture**, not performance qualification. The Evolve view distinguishes that intent from documented bounded implementations and retained outcomes. Its references were inspected at Reploid `49425e01`; the inspector links separately to goals, Work's pure-tool replacement contract, Zero/X's internal improvement episodes, and the retained report. That report records fixture-based adoption tests and unsuccessful model-generated repair attempts, not independently operated recipient adoption or causal recursion. Authorized runtime improvement is part of Reploid's product and does not depend on CI. It cannot publish Doppler releases or rewrite Doe in place.

Poolday belongs inside Reploid's network responsibility. Search policy stays with the application. Rig / ModelIR / TargetPlans / Capsules / Run retain their existing authorities. No new improvement engine is introduced.

## Immediate preview

Open `index.html`. Its default document and SVG rendering code are embedded, so the SVG view does not require a server, network access or installed packages. Some browser security policies may prohibit opening local HTML files; the local server is an alternative.

Drag a box to move it, drag the background to pan, and use the wheel or zoom controls. Click a box or edge for details. The A-B and B-C edge details link to their interface view and operation example. Edit or load JSON, then export JSON or SVG. Layout edits are in memory until exported; nothing edits Reploid, Doppler or Doe repositories.

## Three.js renderer

```sh
npm install
npm start
```

Open `http://localhost:8080`. For another port, use `PORT=8765 npm start`.

The server loads the exact declared dependency `three@0.180.0` from local `node_modules/three/build/`, under `/vendor/three/`. It makes no CDN requests. Dependency installation requires registry access; rendering after installation does not.

Three.js draws boxes, edge lines, arrowheads and depth. SVG text remains on top for readable labels and accessible interaction. An orthographic camera preserves the diagram coordinates. The renderer is WebGL-based; using it does not exercise Doppler's WebGPU inference.

If the dependency or WebGL is unavailable, the same document stays usable in SVG and the renderer indicator says SVG. The engine button retries or switches implementations. This is an explicit graphics fallback, not simulated Three.js execution.

## JSON contract

This is a small custom `box-arrow-diagram/v1` schema. It is **not** Three.js ObjectLoader JSON and does not run through `ObjectLoader.parse()` directly. `source/three-renderer.mjs` maps the data to geometry. It can also be adapted to Cytoscape, React Flow, SVG, Graphviz or another diagram renderer, but those adapters are not included.

Coordinates use top-left origin: `x` increases right, `y` increases down. A node's `x,y` is its upper-left corner. Sizes and line widths are diagram units, then scaled by the viewport.

```json
{
  "id": "A-B",
  "source": "A",
  "target": "B",
  "type": "symbiosis",
  "label": "Requests + experience\nInference + contracts",
  "sourceAnchor": { "side": "right", "offset": 0.5 },
  "targetAnchor": { "side": "left", "offset": 0.5 }
}
```

`source` and `target` identify geometric endpoints. They do not alone make the edge directed. `edgeTypes[type].arrow` determines direction: `none`, `target` or `both`. For a reverse arrow, reverse the endpoints. Mutual benefit deliberately has **no arrowheads**.

`edgeTypes[type].stroke` is `solid`, `dashed` or `dotted`. Required dependencies, optional integration, and information flows have separate legend entries. Labels and details explain what actually crosses a boundary.

Graph edges route from box anchors, with optional explicit `waypoints`. `labelPosition` controls the label independently. Sequence edges use `y` for their chronological row and connect the participants' lifeline centers.

`entities` holds reusable ownership and independence descriptions. View-specific `nodes` reference an entity and specify layout. `contractView` / `exampleView` are local view references, not fetched URLs or claims of actual exported APIs.

Optional view `references` contain a label, HTTPS URL and `kind`: `intent`,
`implementation`, or `evidence`. The inspector renders them as explicit links;
loading diagram JSON never fetches them. Non-HTTPS links and embedded credentials
are rejected. This additive field preserves existing v1 documents.

`schema.json` is a JSON Schema description. `validateDocument()` also checks unique IDs, referential integrity, numerical bounds and known styles. Labels are escaped, not interpreted as HTML. JSON is never evaluated as code. Untrusted graph data does not fetch assets.

## Files

```text
index.html                  Generated interactive preview
diagram.json                Canonical full document
ecosystem.json              Standalone ecosystem document
schema.json                 Format description
package.json                Scripts (start, test, build) and the pinned three dependency
source/core.mjs             Validation, routing, SVG export
source/three-renderer.mjs   Three.js geometry adapter
source/viewer.js            Editing and viewport interaction
source/page.html            HTML/CSS template
build.mjs                   Regenerate the embedded preview
server.mjs                  Read-only loopback server
test/diagram.test.mjs       Data and geometry tests; writes one SVG per view
test/browser-check.mjs      Browser interaction checks (Playwright)
test/unit-results.txt       Recorded unit test output
test/browser-results.txt    Recorded browser check output
review-runtime-improvement.doc.jsonl  Review record for the runtime-improvement view
ecosystem.svg               Static export: Products
interfaces.svg              Static export: Interfaces
runtime-improvement.svg     Static export: Evolve
improvement.svg             Static export: Improve
placement.svg               Static export: Placement
sequence.svg                Static export: Stream
cancellation.svg            Static export: Cancel
recovery.svg                Static export: Recover
adoption.svg                Static export: Adopt
```

When served, the viewer reads `diagram.json`. After editing canonical files, `npm run build` regenerates the standalone embedded copy. `npm start` runs that build automatically. No build tool is required beyond Node for this step.

## Validation performed

- Node tests cover document validation, edge semantics, endpoint routing, escaping, reference safety and SVG exports.
- Browser checks exercise the embedded page in Chromium: all nine views, authority/evidence links, inspector navigation, invalid JSON rejection, node dragging, JSON/SVG downloads, and mobile width.
- JavaScript syntax checks passed, including the Three.js adapter.
- **The Three.js/WebGL path was not executed in the authoring environment because its dependency could not be downloaded.** Install the pinned dependency and inspect the engine indicator locally. The shipped static SVGs and SVG interactions were inspected; that is not a WebGL execution claim.

## Primary documentation used for the renderer

- https://threejs.org/manual/pages/installation.html
- https://threejs.org/docs/pages/OrthographicCamera.html
- https://threejs.org/docs/pages/ShapeGeometry.html
- https://threejs.org/docs/pages/WebGLRenderer.html
- https://github.com/mrdoob/three.js/releases/tag/r180

Three.js is a separate dependency with its own MIT license. No font assets or model weights are bundled.

Follow-up validation and source scope: [runtime improvement diagram review](review-runtime-improvement.doc.jsonl).
