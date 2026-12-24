import { CHOROPLETH_COLORS, CLASSES } from "./choropleth.generated";
export { CHOROPLETH_COLORS, CLASSES, NO_DATA_COLOR } from "./choropleth.generated";

// Hard edges keep the key from showing colours that the map cannot paint.
const stop = (i: number) => `${((i / CLASSES) * 100).toFixed(4)}%`;
export const CHOROPLETH_GRADIENT_STOPS = CHOROPLETH_COLORS
  .map((color, i) => `${color} ${stop(i)} ${stop(i + 1)}`)
  .join(", ");
