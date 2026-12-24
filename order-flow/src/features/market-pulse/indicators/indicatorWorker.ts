import { IndicatorReplay, type ReplayRequest } from './replay';

const replay = new IndicatorReplay();
self.addEventListener('message', (event: MessageEvent<ReplayRequest>) => {
  self.postMessage(replay.sync(event.data));
});
