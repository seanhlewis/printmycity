/* eslint-disable @typescript-eslint/no-explicit-any */
// Drag-to-draw rectangle mode for mapbox-gl-draw.
// Press, drag, release to draw a box. Map panning is disabled while active so
// the left mouse button is dedicated to drawing.

const DrawRectangle: any = {
  onSetup(this: any) {
    const rect = this.newFeature({
      type: "Feature",
      properties: {},
      geometry: { type: "Polygon", coordinates: [[]] },
    });
    this.addFeature(rect);
    this.clearSelectedFeatures();
    this.updateUIClasses({ mouse: "add" });
    this.setActionableState({ trash: true });
    this.map.dragPan.disable();
    return { rect, dragging: false };
  },

  onMouseDown(this: any, state: any, e: any) {
    state.dragging = true;
    state.start = [e.lngLat.lng, e.lngLat.lat];
  },

  onDrag(this: any, state: any, e: any) {
    if (!state.dragging) return;
    const [sx, sy] = state.start;
    const ex = e.lngLat.lng;
    const ey = e.lngLat.lat;
    state.rect.updateCoordinate("0.0", sx, sy);
    state.rect.updateCoordinate("0.1", ex, sy);
    state.rect.updateCoordinate("0.2", ex, ey);
    state.rect.updateCoordinate("0.3", sx, ey);
    state.rect.updateCoordinate("0.4", sx, sy);
  },

  onMouseUp(this: any, state: any) {
    if (!state.dragging) return;
    state.dragging = false;
    this.changeMode("simple_select", { featureIds: [state.rect.id] });
  },

  onKeyUp(this: any, _state: any, e: any) {
    if (e.keyCode === 27) this.changeMode("simple_select");
  },

  onStop(this: any, state: any) {
    this.map.dragPan.enable();
    this.updateUIClasses({ mouse: "none" });
    this.activateUIButton();
    if (this.getFeature(state.rect.id) === undefined) return;
    state.rect.removeCoordinate("0.4");
    if (state.rect.isValid()) {
      this.map.fire("draw.create", { features: [state.rect.toGeoJSON()] });
    } else {
      this.deleteFeature([state.rect.id], { silent: true });
    }
  },

  toDisplayFeatures(this: any, state: any, geojson: any, display: any) {
    // don't try to render the empty placeholder ring before the first drag
    const ring = geojson.geometry?.coordinates?.[0];
    if (!ring || ring.length < 4) return;
    geojson.properties.active =
      geojson.properties.id === state.rect.id ? "true" : "false";
    return display(geojson);
  },

  onTrash(this: any, state: any) {
    this.map.dragPan.enable();
    this.deleteFeature([state.rect.id], { silent: true });
    this.changeMode("simple_select");
  },
};

export default DrawRectangle;
