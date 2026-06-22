// Common consumer/prosumer FDM printer build volumes (mm).
// bed = [width(X), depth(Y), height(Z)]. Sizes are manufacturer build volumes;
// we apply a default safety margin in the tiling step so prints don't run to
// the very edge of the plate.

export type Printer = {
  id: string;
  brand: string;
  name: string;
  bed: [number, number, number]; // x, y, z in mm
  popular?: boolean;
};

export const PRINTERS: Printer[] = [
  // --- Bambu Lab ---
  { id: "bambu-a1-mini", brand: "Bambu Lab", name: "A1 mini", bed: [180, 180, 180], popular: true },
  { id: "bambu-a1", brand: "Bambu Lab", name: "A1", bed: [256, 256, 256], popular: true },
  { id: "bambu-p1p", brand: "Bambu Lab", name: "P1P", bed: [256, 256, 256] },
  { id: "bambu-p1s", brand: "Bambu Lab", name: "P1S", bed: [256, 256, 256], popular: true },
  { id: "bambu-x1c", brand: "Bambu Lab", name: "X1 Carbon", bed: [256, 256, 256], popular: true },
  { id: "bambu-h2d", brand: "Bambu Lab", name: "H2D", bed: [350, 320, 325] },

  // --- Prusa ---
  { id: "prusa-mk4", brand: "Prusa", name: "MK4 / MK4S", bed: [250, 210, 220], popular: true },
  { id: "prusa-mk3", brand: "Prusa", name: "MK3S+", bed: [250, 210, 210] },
  { id: "prusa-mini", brand: "Prusa", name: "MINI+", bed: [180, 180, 180] },
  { id: "prusa-xl", brand: "Prusa", name: "XL", bed: [360, 360, 360], popular: true },
  { id: "prusa-core-one", brand: "Prusa", name: "CORE One", bed: [250, 220, 270] },

  // --- Creality ---
  { id: "ender3", brand: "Creality", name: "Ender 3 / V2 / V3", bed: [220, 220, 250], popular: true },
  { id: "ender3-s1", brand: "Creality", name: "Ender 3 S1", bed: [220, 220, 270] },
  { id: "ender5", brand: "Creality", name: "Ender 5 / Plus", bed: [220, 220, 300] },
  { id: "k1", brand: "Creality", name: "K1", bed: [220, 220, 250] },
  { id: "k1-max", brand: "Creality", name: "K1 Max", bed: [300, 300, 300] },
  { id: "cr10", brand: "Creality", name: "CR-10 / Smart", bed: [300, 300, 400] },

  // --- Anycubic ---
  { id: "kobra2", brand: "Anycubic", name: "Kobra 2 / Pro", bed: [220, 220, 250] },
  { id: "kobra2-max", brand: "Anycubic", name: "Kobra 2 Max", bed: [420, 420, 500] },

  // --- Elegoo ---
  { id: "neptune4", brand: "Elegoo", name: "Neptune 4", bed: [225, 225, 265] },
  { id: "neptune4-max", brand: "Elegoo", name: "Neptune 4 Max", bed: [420, 420, 480] },
  { id: "centauri", brand: "Elegoo", name: "Centauri Carbon", bed: [256, 256, 256] },

  // --- Large format / DIY ---
  { id: "voron-350", brand: "Voron", name: "2.4 / Trident (350)", bed: [350, 350, 350] },
  { id: "voron-250", brand: "Voron", name: "2.4 / Trident (250)", bed: [250, 250, 250] },
  { id: "qidi-plus4", brand: "Qidi", name: "Plus 4", bed: [305, 305, 280] },
];

export const DEFAULT_PRINTER_ID = "bambu-p1s";

// A handful of finished-size presets (longest horizontal side, mm).
export const SIZE_PRESETS = [
  { label: "Desk model", longest: 150 },
  { label: "Single plate", longest: 230 },
  { label: "Coffee-table", longest: 500 },
  { label: "Wall map", longest: 1000 },
  { label: "Room-scale", longest: 2000 },
];
