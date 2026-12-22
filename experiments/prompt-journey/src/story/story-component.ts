import { createComponent, Types } from '@iwsdk/core';

/** The whole show's state. Jump anywhere: set gotoChapter + gotoStep, then bump gotoCount. */
export const Story = createComponent('Story', {
  chapter: { type: Types.Int32, default: 0, min: 0, max: 12 },
  step: { type: Types.Int32, default: 0, min: 0 },
  progress: { type: Types.Float32, default: 0, min: 0, max: 1, help: 'read-only' },
  gotoChapter: { type: Types.Int32, default: 0, min: 0, max: 12 },
  gotoStep: { type: Types.Int32, default: 0, min: 0 },
  gotoProgress: { type: Types.Float32, default: 0, min: 0, max: 1 },
  gotoCount: { type: Types.Int32, default: 0, help: 'Bump to jump to gotoChapter/gotoStep/gotoProgress' },
  speed: { type: Types.Float32, default: 1, min: 0, max: 20, help: '0 pauses the story clock' },
  autoAfter: { type: Types.Float32, default: 30, help: 'Seconds before an untouched handle moves by itself' },
  sound: { type: Types.Boolean, default: true },
  statClockMs: { type: Types.Float32, default: 0, help: 'read-only' },
  statHands: { type: Types.String, default: '', help: 'read-only' },
  statPull: { type: Types.Boolean, default: false, help: 'read-only: the current step waits for a pull' },
}, 'State of the prompt journey');
