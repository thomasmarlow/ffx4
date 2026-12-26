# FFx4

A browser racing sim on an endless, procedurally generated neon ribbon: loops, corkscrews and wall rides with gravity
always pointing into the track, a constant stream of rivals with their own personalities, and a late-80s onboard
broadcast look.

**Play:** https://thomasmarlow.github.io/ffx4/

- Best with a steering wheel (Gamepad API; a calibration wizard runs on first start). Keyboard works too:
  arrows / WASD, `E` / `Q` shift, `R` back to track, `C` camera, `Esc` menu, `F` fullscreen.
- With a wheel, the whole menu is driven from it: paddles select, turn the wheel to change a value,
  throttle to start, brake to go back.
- Chrome on desktop. Sound needs one key press or click per page load (browser rule).
- Force feedback is not available in the hosted version: it needs a local bridge to the wheel.

No build step: plain JavaScript, three.js from a CDN.
