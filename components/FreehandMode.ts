/* eslint-disable @typescript-eslint/no-explicit-any */
// Freehand draw mode for mapbox-gl-draw.
// Press and drag to trace a freeform shape; release to close it. Map panning is
// disabled while active so the left mouse button is dedicated to drawing.

const Freehand: any = {
  onSetup(this: any) {
    const poly = this.newFeature({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[]] },
    });
    this.addFeature(poly);
    this.clearSelectedFeatures();
    this.updateUIClasses({ mouse: "add" });
    this.setActionableState({ trash: true });
    this.map.dragPan.disable();
    return { poly, dragging: false, count: 0 };
  },

  onMouseDown(this: any, state: any, e: any) {
    state.dragging = true;
    state.count = 0;
    state.poly.updateCoordinate(`0.${state.count}`, e.lngLat.lng, e.lngLat.lat);
    state.count++;
  },

  onDrag(this: any, state: any, e: any) {
    if (!state.dragging) return;
    // sample points as the cursor moves to build the freeform outline
    state.poly.updateCoordinate(`0.${state.count}`, e.lngLat.lng, e.lngLat.lat);
    state.count++;
  },

  onMouseUp(this: any, state: any) {
    if (!state.dragging) return;
    state.dragging = false;
    this.changeMode("simple_select", { featureIds: [state.poly.id] });
  },

  onKeyUp(this: any, _state: any, e: any) {
    if (e.keyCode === 27) this.changeMode("simple_select");
  },

  onStop(this: any, state: any) {
    this.map.dragPan.enable();
    this.updateUIClasses({ mouse: "none" });
    this.activateUIButton();
    if (this.getFeature(state.poly.id) === undefined) return;
    if (state.poly.isValid()) {
      this.map.fire("draw.create", { features: [state.poly.toGeoJSON()] });
    } else {
      this.deleteFeature([state.poly.id], { silent: true });
    }
  },

  toDisplayFeatures(this: any, state: any, geojson: any, display: any) {
    // need at least a few points before a polygon ring is renderable
    const ring = geojson.geometry?.coordinates?.[0];
    if (!ring || ring.length < 3) return;
    geojson.properties.active =
      geojson.properties.id === state.poly.id ? "true" : "false";
    return display(geojson);
  },

  onTrash(this: any, state: any) {
    this.map.dragPan.enable();
    this.deleteFeature([state.poly.id], { silent: true });
    this.changeMode("simple_select");
  },
};

export default Freehand;
