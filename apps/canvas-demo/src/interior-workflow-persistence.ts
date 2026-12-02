import localforage from "localforage";
import type { DxfFloorPlan } from "./dxf-floor-plan";
import type { RoomCamera, RoomLocation } from "./room-location";
import type { InteriorCandidate, InteriorRefinementTarget } from "./interior-candidates";
import type { InteriorDesignDocument, InteriorSchemeSnapshot } from "./interior-document";
import type { InteriorAssistantAttachment } from "./interior-design-assistant-ai";
import type { InteriorRoomLayoutAnalysis } from "./interior-room-layout";
import type { FloorPlanLayout } from "./floor-plan-editor/layout";

export type InteriorImageGenerationSettings = { model: string; quality: string; size: string; count: string; background: string };

export type InteriorRoomFurniturePlan = {
    category: string;
    count: number | null;
    relativePosition: string;
    orientation?: string;
    appearance?: string;
    reference?: { assetId: string } | null;
};

export type InteriorFurnitureReference = {
    catalogId: string;
    assetId: string;
    name: string;
    type: string;
    group: string;
    variant: string;
    style_tags?: string[];
    material_tags?: string[];
    color_tags?: string[];
    room_tags?: string[];
    function_tags?: string[];
    visual_description?: string;
    shape?: string;
    width_m?: number;
    depth_m?: number;
    height_m?: number;
    diameter_m?: number;
};

export type InteriorWorkflowRoom = {
    id: string;
    name: string;
    type: string;
    brief: string;
    designPrompt?: string;
    usePerspectiveDraft?: boolean;
    usePlanOnlyGeneration?: boolean;
    useAiFurnitureMatching?: boolean;
    useFloorPlanLayout?: boolean;
    referenceAssetIds: string[];
    furniturePlan?: InteriorRoomFurniturePlan[];
    furniturePlanSource?: "ai" | "manual";
    layoutAnalysis?: InteriorRoomLayoutAnalysis;
    camera?: RoomCamera;
    cameraReferenceAssetId?: string;
    furnitureReferences?: InteriorFurnitureReference[];
    resultAssetId?: string;
    cadSource?: { planId: string; candidateId: string };
    location?: RoomLocation;
    candidates?: InteriorCandidate[];
};

export type InteriorWorkingState = {
    stage: number;
    activeRoomId?: string;
    floorPlanId: string;
    style: string;
    rooms: InteriorWorkflowRoom[];
    birdseyeAssetId?: string;
    birdseyeCandidates?: InteriorCandidate[];
    wholeHomeAssetId?: string;
    wholeHomeCandidates?: InteriorCandidate[];
    cadPlan?: DxfFloorPlan;
    cadReference?: { planId: string; assetId: string; layer?: string; fileName: string; skippedEntities: number };
    workingCopyName?: string;
    sourceSnapshotId?: string;
    imageSettings?: InteriorImageGenerationSettings;
    referenceAssetIds?: string[];
    floorPlanLayouts?: FloorPlanLayout[];
};

export type InteriorWorkflowState = InteriorWorkingState & {
    appliedCadRoomScanId?: string;
    cadPlanWorkspaces?: CadPlanWorkspace[];
    pendingRefinement?: { target: InteriorRefinementTarget; sourceAssetId: string };
    snapshots?: InteriorSchemeSnapshot[];
    document?: InteriorDesignDocument;
    assistantMaterials?: InteriorAssistantAttachment[];
};

export type CadPlanWorkspace = Pick<InteriorWorkingState, "floorPlanId" | "rooms" | "activeRoomId" | "birdseyeAssetId" | "wholeHomeAssetId">
    & { appliedCadRoomScanId?: string };

const store = localforage.createInstance({ name: "infinite-canvas-demo", storeName: "interior-workflows" });
const writeQueues = new Map<string, Promise<unknown>>();

export async function loadInteriorWorkflow(projectId: string) {
    await writeQueues.get(projectId);
    return store.getItem<InteriorWorkflowState>(projectId);
}

export function saveInteriorWorkflow(projectId: string, state: InteriorWorkflowState) {
    const snapshot = structuredClone(state);
    const write = (writeQueues.get(projectId) || Promise.resolve()).catch(() => undefined).then(() => store.setItem(projectId, snapshot));
    writeQueues.set(projectId, write);
    const clear = () => { if (writeQueues.get(projectId) === write) writeQueues.delete(projectId); };
    void write.then(clear, clear);
    return write;
}

export function deleteInteriorWorkflow(projectId: string) {
    const write = (writeQueues.get(projectId) || Promise.resolve()).catch(() => undefined).then(() => store.removeItem(projectId));
    writeQueues.set(projectId, write);
    const clear = () => { if (writeQueues.get(projectId) === write) writeQueues.delete(projectId); };
    void write.then(clear, clear);
    return write;
}
