import { parentPort, workerData } from 'node:worker_threads';
import { analyzeBeats } from '../../../../mcp-server/dist/video-studio/edit/beat-map.js';

parentPort.postMessage(analyzeBeats(new Float32Array(workerData.pcm), workerData.options));
