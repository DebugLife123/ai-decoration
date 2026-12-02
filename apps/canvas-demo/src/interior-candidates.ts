import type { InteriorFurnitureReference, InteriorWorkflowRoom, InteriorWorkflowState } from "./interior-workflow-persistence";
import { getRoomCamera, type InteriorRoomCameraView } from "./interior-room-layout";
import type { RoomCamera } from "./room-location";
import type { RoomFurnitureMatch } from "./room-furniture-matching";

export type InteriorCandidate = {
    assetId: string;
    inputKey: string;
    prompt: string;
    model: string;
    sourceAssetIds: string[];
    generationReferences?: Array<{ assetId: string; label: string }>;
    layoutAnalysisTimedOut?: true;
    furnitureMatches?: RoomFurnitureMatch[];
    geometryEvidence?: string;
    cameraView?: InteriorRoomCameraView;
    camera?: RoomCamera;
    cameraReferenceAssetId?: string;
    designVariant?: { name: string; style: string; furniture: InteriorFurnitureReference[] };
    refinement?: { sourceAssetId: string; nodeId?: string; relation: "recorded" | "manual"; note: string };
};

export type InteriorRefinementTarget = { kind: "birdseye" } | { kind: "whole-home" } | { kind: "room"; roomId: string };

export function birdseyeInputKey(floorPlanId: string, style: string) {
    return JSON.stringify([floorPlanId, style]);
}

export function wholeHomeInputKey(floorPlanId: string, style: string, birdseyeAssetId: string | undefined, adoptedRoomAssetIds: string[]) {
    return JSON.stringify([floorPlanId, style, birdseyeAssetId, adoptedRoomAssetIds]);
}

export function roomInputKey(floorPlanId: string, style: string, birdseyeAssetId: string | undefined, room: InteriorWorkflowRoom) {
    const camera = getRoomCamera(room, floorPlanId);
    const editedCameraViews = room.layoutAnalysis?.views?.filter((view) => view.designerEdited).map(({ name, prompt, note }) => ({ name, prompt, note }));
    const cameraConditions = camera ? [{ camera, space: room.layoutAnalysis?.space || "" }] : [
        ...(room.cameraReferenceAssetId ? [{ cameraReferenceAssetId: room.cameraReferenceAssetId }] : []),
        ...(editedCameraViews?.length ? [{ editedCameraViews }] : []),
    ];
    return JSON.stringify([floorPlanId, style, birdseyeAssetId, room.id, room.name.trim(), room.type, room.brief.trim(), room.referenceAssetIds, room.location, room.furniturePlan, room.furniturePlanSource, ...cameraConditions, ...(room.designPrompt === undefined ? [] : [{ designPrompt: room.designPrompt }])]);
}

export function currentCandidate(candidates: InteriorCandidate[] | undefined, adoptedId: string | undefined, inputKey: string, availableIds: Set<string>) {
    return candidates?.find((candidate) => candidate.assetId === adoptedId && candidate.inputKey === inputKey && availableIds.has(candidate.assetId) && candidate.sourceAssetIds.every((id) => availableIds.has(id)));
}

export function candidateRemovalReason(state: InteriorWorkflowState, assetId: string): string | undefined {
    if (state.birdseyeAssetId === assetId || state.wholeHomeAssetId === assetId || state.rooms.some((room) => room.resultAssetId === assetId)) return "这张候选已被采用，请先取消采用或改用其他方案。";
    if (state.pendingRefinement?.sourceAssetId === assetId) return "这张候选正在精修，请先结束本次精修。";
    const candidates = [...(state.birdseyeCandidates || []), ...(state.wholeHomeCandidates || []), ...state.rooms.flatMap((room) => room.candidates || [])];
    if (candidates.some((candidate) => candidate.assetId !== assetId && (candidate.sourceAssetIds.includes(assetId) || candidate.refinement?.sourceAssetId === assetId))) return "其他候选仍依赖这张图片，请先整理后续候选。";
}

export function removeInteriorCandidate(state: InteriorWorkflowState, target: InteriorRefinementTarget, assetId: string): InteriorWorkflowState {
    const candidates = target.kind === "birdseye" ? state.birdseyeCandidates : target.kind === "whole-home" ? state.wholeHomeCandidates : state.rooms.find((room) => room.id === target.roomId)?.candidates;
    if (!candidates?.some((candidate) => candidate.assetId === assetId)) throw new Error("候选已不存在，请重新打开列表。");
    const reason = candidateRemovalReason(state, assetId);
    if (reason) throw new Error(reason);
    if (target.kind === "birdseye") return { ...state, birdseyeCandidates: candidates.filter((candidate) => candidate.assetId !== assetId) };
    if (target.kind === "whole-home") return { ...state, wholeHomeCandidates: candidates.filter((candidate) => candidate.assetId !== assetId) };
    return { ...state, rooms: state.rooms.map((room) => room.id === target.roomId ? { ...room, candidates: room.candidates?.filter((candidate) => candidate.assetId !== assetId) } : room) };
}
