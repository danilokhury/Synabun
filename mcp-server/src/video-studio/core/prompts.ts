import type { Reference, VideoProject } from '../contracts.js';

type Attachment = Pick<Reference, 'assetId' | 'role'>;
function findScene(project: VideoProject, sceneId: string) {
  const scene = project.scenes.find(scene => scene.id === sceneId);
  if (!scene) throw new Error('Unknown scene ' + sceneId);
  return scene;
}

export function framePrompt(project: VideoProject, sceneId: string, maxRefs: number | null, coveragePrompt?: string) {
  const scene = findScene(project, sceneId);
  const { styleText, references: bibleRefs, anchorAssetId } = project.styleBible;
  const cap = maxRefs ?? Infinity;
  if (maxRefs !== null && (!Number.isSafeInteger(cap) || cap < 0)) throw new Error('Invalid reference cap');
  const anchored = project.scenes[0].id !== sceneId || coveragePrompt !== undefined;
  const references: Attachment[] = [];
  const text = [styleText, coveragePrompt ?? (scene.framePrompt.trim() || scene.description)];
  if (anchored) {
    if (!anchorAssetId || cap < 1) throw new Error('A later frame requires the approved style anchor');
    references.push({ assetId: anchorAssetId, role: 'style' });
  }
  for (const role of ['character', 'object'] as const) {
    for (const ref of bibleRefs.filter(ref => ref.role === role && scene.references.includes(ref.id))) {
      if (references.length >= cap) break;
      if (!ref.assetId) throw new Error('Missing reference asset ' + ref.id);
      references.push({ assetId: ref.assetId, role });
      text.push(ref.name + ' from image ' + references.length + (ref.description ? ', ' + ref.description : ''));
    }
  }
  if (anchored) text.push('Use the same style, lighting and aesthetic from image 1.');
  return { prompt: text.filter(Boolean).join('\n'), references };
}

export function motionPrompt(project: VideoProject, sceneId: string) {
  const scene = findScene(project, sceneId);
  if (!scene.motionPrompt?.trim() || !scene.frameAssetId) throw new Error('A motion prompt and approved first frame are required');
  return {
    prompt: scene.motionPrompt.trim() + '\nUse the attached image as the first frame.',
    references: [{ assetId: scene.frameAssetId, role: 'first-frame' }] satisfies Attachment[],
  };
}
