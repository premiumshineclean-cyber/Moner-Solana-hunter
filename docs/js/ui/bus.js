// Lets views ask for a redraw without importing the app shell.
let redraw = () => {};
export const setRerender = (fn) => { redraw = fn; };
export const rerender = () => redraw();
export const currentHash = () => location.hash || '#/';
