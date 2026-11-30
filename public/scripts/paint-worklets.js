if (typeof CSS !== 'undefined' && 'paintWorklet' in CSS) {
  try {
    CSS.paintWorklet.addModule('/worklets/smooth-corners.js');
    CSS.paintWorklet.addModule('/worklets/skeleton-shimmer.js');
  } catch (e) {}
}
