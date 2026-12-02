import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type SetStateAction } from "react";
import { Alert, Button, Checkbox, Input, Modal, Popconfirm, Select } from "antd";
import { ClipboardList, Eye, FileText, Layers, Map as MapIcon, MapPin, Plus, Sparkles, Trash2, Upload, X } from "lucide-react";
import { CanvasFurnitureLibrary, defaultCanvasGenerationPreferences, type CanvasAgentBridgeContext, type CanvasGenerationConfig, type CanvasGenerationPreferences, type CanvasImageGeneration, type CanvasProjectAsset, type CanvasSelection } from "@infinite-canvas/core";
import { ImageSettingsPanel } from "@infinite-canvas/core/host/settings/image";
import { CanvasModelPicker } from "@infinite-canvas/core/canvas/components/canvas-model-picker";
import { parseAspectRatio, parsePixelSize } from "@infinite-canvas/core/canvas/media-size";
import type { CanvasConnection, CanvasNodeData } from "@infinite-canvas/core/canvas/types/canvas";
import { CanvasWorkbenchLayout } from "@infinite-canvas/core";
import type { CanvasTheme } from "@infinite-canvas/core/canvas-theme";
import type { CanvasFurnitureCatalog } from "@infinite-canvas/core/furniture-catalog";
import { nanoid } from "nanoid";
import { loadInteriorWorkflow, saveInteriorWorkflow, type CadPlanWorkspace, type InteriorFurnitureReference, type InteriorImageGenerationSettings, type InteriorWorkflowRoom, type InteriorWorkflowState, type InteriorWorkingState } from "./interior-workflow-persistence";
import { DxfFloorPlanPanel } from "./dxf-floor-plan-panel";
import type { DxfFloorPlan, DxfOutline } from "./dxf-floor-plan";
import { activeProjectCadPlanVariant, adoptProjectCadFloorPlan, loadProjectCadDrawing, projectCadPlanVariants, subscribeToProjectCadDrawing, type ProjectCadDrawing } from "./project-cad-drawing";
import { cadFurnitureProductIds, cadFurnitureProductMime, cadFurnitureReferenceId } from "./cad-furniture-product";
import { cadRoomBoundaries, roomsFromCadScan, roomWithCadBoundary } from "./cad-room-boundary";
import { createDxfFloorPlanImage, type DxfPreviewSize } from "./dxf-floor-plan-image";
import { canvasDemoPersistence } from "./mock-persistence";
import { RoomLocationDialog, type RoomLocationMode } from "./room-location-dialog";
import { FloorPlanPreview } from "./floor-plan-preview";
import { createRoomLocationReference, isRoomCameraValid, isRoomLocationValid, locateCadRoom, roomCameraGeometry, roomLocationBounds, type RoomCamera, type RoomLocation } from "./room-location";
import { InteriorCandidateList, InteriorGenerationEvidence, type GenerationEvidenceReference } from "./interior-candidate-list";
import { birdseyeInputKey, candidateRemovalReason, currentCandidate, removeInteriorCandidate, roomInputKey, wholeHomeInputKey, type InteriorCandidate, type InteriorRefinementTarget } from "./interior-candidates";
import { InteriorRefinementDialog } from "./interior-refinement-dialog";
import { createRefinementCandidate, refinementAssetIds } from "./interior-refinement";
import { attachInteriorDocumentWorkflowRefs, createInteriorDesignDocument, downloadInteriorDocument, downloadInteriorDocumentDocx, type InteriorDesignDocument, type InteriorDocumentSection, type InteriorSchemeSnapshot } from "./interior-document";
import { InteriorDesignAssistant } from "./interior-design-assistant";
import { generateInteriorDesignAdvice, type InteriorAssistantAttachment, type InteriorAssistantMessage, type InteriorAssistantRequest, type InteriorAssistantRoomVariant, type InteriorAssistantToolCall, type InteriorAssistantToolResult, type InteriorAssistantToolStep } from "./interior-design-assistant-ai";
import { generateInteriorDocument } from "./interior-document-ai";
import { InteriorDocumentEditor } from "./interior-document-editor";
import { readInteriorResultImage } from "./interior-result-image";
import { resolveInteriorSelection, type InteriorSelectionOwner } from "./interior-selection";
import { detectInteriorRooms, type InteriorRoomSuggestion } from "./interior-room-detection-ai";
import { InteriorRoomDetectionDialog, type ReviewedRoomSuggestion } from "./interior-room-detection-dialog";
import { InteriorReferenceImages } from "./interior-reference-images";
import { furnitureCategory, furnitureDimensions, furnitureGroupLabels, furnitureImageUrl, searchFurnitureCatalog, type FurnitureCatalogItem } from "./furniture-catalog";
import { createFurnitureCatalogPreview } from "./furniture-catalog-preview";
import { canBindFurnitureByCategory, furnitureCategoryKey, matchedFurniturePrompt, productFurnitureCategoryKey, requestFurnitureMatches, type FurnitureMatchRequest, type RoomFurnitureMatch } from "./room-furniture-matching";
import { analyzeInteriorRoomLayout, getRoomCamera, hasCurrentRoomLayout, InteriorRoomLayoutTimeout, isRoomCameraAxisAligned, roomCameraPrompt, roomDesignPromptDraft, roomFurniturePlanText, roomFurniturePlanValidationError, type InteriorRoomLayoutRequest, type InteriorRoomLayoutResult } from "./interior-room-layout";
import { createRoomPerspectiveDraft, roomPerspectiveVersion } from "./room-perspective";
import { createWholeHomeRoomReference } from "./whole-home-room-reference";
import { planFurnitureLabels, planPositionMm, planRoomEntities, planSeatView, planStructurePrompt, planViewPosition, scaleOf, type FloorPlanLayout } from "./floor-plan-editor/layout";
import type { RoomFrameVisibility } from "./floor-plan-editor/frame-visibility";
import { describeRoomFrame } from "./floor-plan-editor/view-composition";
import type { RoomGeometryChange } from "./floor-plan-editor/room-wall-boundary";

const FloorPlanEditor = lazy(() => import("./floor-plan-editor/editor"));

type Room = InteriorWorkflowRoom;
type RoomGenerationPreview = {
    roomId: string;
    key: string;
    annotationKey: string;
    count: number;
    planOnly: boolean;
    usePerspectiveDraft: boolean;
    planRevision?: string;
    cadRevision?: string;
    cadNotice?: string;
    layoutRecognitionNotice?: string;
    cadFurnitureOnly: boolean;
    perspectiveUnavailable: boolean;
    layoutAnalysisTimedOut?: true;
    structuralReferenceCount: number;
    matchingWarning?: string;
    configuredSize: string;
    frameVisibility?: RoomFrameVisibility;
    geometryEvidence?: string;
    settings: Pick<CanvasGenerationConfig, "model" | "quality" | "size" | "background">;
    prompt: string;
    references: GenerationEvidenceReference[];
    furnitureMatches: RoomFurnitureMatch[];
    unmatchedReferences: GenerationEvidenceReference[];
};
type Props = {
    theme: CanvasTheme;
    projectId: string;
    projectTitle: string;
    assets: CanvasProjectAsset[];
    assetTags: Record<string, string[]>;
    projectNodes: CanvasNodeData[];
    projectConnections: CanvasConnection[];
    canvasSelection: CanvasSelection;
    getAgentContext: () => CanvasAgentBridgeContext | null;
    onInspectorContainer: (element: HTMLDivElement | null) => void;
    loading: boolean;
    imageGeneration?: CanvasImageGeneration;
    imageModel: string;
    furnitureCatalog: CanvasFurnitureCatalog;
    imageGatewayReady: boolean;
    readAssetContent: (projectId: string, assetId: string, signal?: AbortSignal) => Promise<Blob>;
    imageGatewayStatus: string;
    onCheckImageGateway: () => void;
    generationPreferences: CanvasGenerationPreferences;
    importImage: (projectId: string, file: File, signal?: AbortSignal) => Promise<CanvasProjectAsset>;
    flushAssetPersistence: () => Promise<void>;
    getProject: (id: string) => { nodes: any[]; connections: any[] } | null;
    onOpenCad: (trigger: HTMLElement) => void;
    onOpenCanvas: (asset: CanvasProjectAsset) => void;
    onGeneratedAsset: (asset: CanvasProjectAsset, sourceAssetId: string, prompt: string) => void;
    onUpload: () => void;
    headerStart: ReactNode;
    headerEnd: ReactNode;
    assetPanel: ReactNode;
    historyPanel: ReactNode;
    onExportProjectBackup: (workflow: InteriorWorkflowState) => Promise<void>;
    onImportProjectBackup: (file: File) => Promise<void>;
    children: ReactNode;
};

function createDefaultRoom(name = "客厅", type = "客厅"): Room { return { id: nanoid(), name, type, brief: "", referenceAssetIds: [] }; }
function createSuggestedRoom(suggestion: InteriorRoomSuggestion, floorPlanId: string): Room {
    return {
        ...createDefaultRoom(suggestion.name, suggestion.type),
        brief: suggestion.brief,
        furniturePlan: suggestion.furniturePlan,
        ...(suggestion.furniturePlan ? { furniturePlanSource: "ai" } : {}),
        ...(suggestion.points ? { location: { floorPlanId, origin: "ai", points: suggestion.points } } : {}),
    };
}
function getFloorPlanAnnotations(rooms: Room[], floorPlanId: string) {
    return rooms.flatMap(({ id, name, location }) => isRoomLocationValid(location, floorPlanId) ? [{ id, name, location }] : []);
}
function roomCadRevision(drawing: ProjectCadDrawing | undefined, room: Room, floorPlanId: string) {
    if (room.useFloorPlanLayout || drawing?.registration?.floorPlanId !== floorPlanId) return;
    if (room.usePlanOnlyGeneration !== false || drawing.roomLinks?.some((link) => link.roomId === room.id)) return drawing.revision;
}
function roomFurnitureDimensions(item: InteriorFurnitureReference) {
    return furnitureDimensions({ widthM: item.width_m, depthM: item.depth_m, heightM: item.height_m, diameterM: item.diameter_m });
}

function furnitureAppearanceDescription(item: InteriorFurnitureReference) {
    return [item.variant, item.shape, ...(item.color_tags || []), ...(item.material_tags || []), item.visual_description].filter(Boolean).join(" · ");
}

function projectFurnitureReferences(rooms: Room[]) {
    const references = new Map<string, InteriorFurnitureReference>();
    for (const room of rooms) {
        for (const candidate of room.candidates || []) {
            for (const reference of candidate.designVariant?.furniture || []) references.set(reference.assetId, reference);
        }
    }
    for (const room of rooms) {
        for (const reference of room.furnitureReferences || []) references.set(reference.assetId, reference);
    }
    return references;
}

function roomFurnitureMatchKey(inputKey: string, referenceIds: string[], tags: Record<string, string[]>, products: Map<string, InteriorFurnitureReference>, useAiMatching: boolean) {
    return JSON.stringify([inputKey, useAiMatching, referenceIds.map((id) => [id, tags[id] || [], products.get(id)])]);
}

async function readInteriorAssetDataUrl(url: string, signal: AbortSignal) {
    if (url.startsWith("data:")) return url;
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error("读取设计参考图片失败，请重新选择素材后重试。");
    const blob = await response.blob();
    return readInteriorBlobDataUrl(blob, signal);
}

function readInteriorBlobDataUrl(blob: Blob, signal: AbortSignal) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("设计参考图片读取失败。"));
        reader.onerror = () => reject(new Error("设计参考图片读取失败。"));
        reader.onabort = () => reject(new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", () => reader.abort(), { once: true });
        reader.readAsDataURL(blob);
    });
}

export default function InteriorWorkflow({ theme, projectId, projectTitle, assets, assetTags, projectNodes, projectConnections, canvasSelection, getAgentContext, onInspectorContainer, loading, imageGeneration, imageModel, furnitureCatalog, imageGatewayReady, imageGatewayStatus, onCheckImageGateway, generationPreferences, importImage, readAssetContent, flushAssetPersistence, getProject, onOpenCad, onOpenCanvas, onGeneratedAsset, onUpload, headerStart, headerEnd, assetPanel, historyPanel, onExportProjectBackup, onImportProjectBackup, children }: Props) {
    const workflowScope = useMemo(() => ({ projectId }), [projectId]);
    const workflowScopeRef = useRef<typeof workflowScope | null>(workflowScope);
    workflowScopeRef.current = workflowScope;
    const isCurrentWorkflowProject = () => workflowScopeRef.current === workflowScope;
    const assertCurrentWorkflowProject = (signal?: AbortSignal) => {
        signal?.throwIfAborted();
        if (!isCurrentWorkflowProject()) throw new DOMException("项目已切换，旧操作已取消。", "AbortError");
    };
    const imageAssets = useMemo(() => assets.filter((asset) => asset.kind === "IMAGE"), [assets]);
    const imageAssetsRef = useRef(imageAssets);
    imageAssetsRef.current = imageAssets;
    const pendingAssetsRef = useRef(new Map<string, CanvasProjectAsset>());
    const importedAssistantAttachmentsRef = useRef(new Map<string, CanvasProjectAsset>());
    const furnitureSearchResultsRef = useRef(new Map<string, Map<string, FurnitureCatalogItem>>());
    const furnitureSearchResultsForRequestRef = useRef(new Map<string, Map<string, FurnitureCatalogItem>>());
    const importedFurnitureRef = useRef(new Map<string, CanvasProjectAsset>());
    const [furnitureMatchPreview, setFurnitureMatchPreview] = useState<{ key: string; requirements: string; items: RoomFurnitureMatch[]; error?: string; catalogUnavailable?: boolean }>();
    const [roomGenerationPreview, setRoomGenerationPreview] = useState<RoomGenerationPreview>();
    const [storedCad, setStoredCad] = useState<{ projectId: string; drawing?: ProjectCadDrawing }>();
    const projectCadDrawing = storedCad?.projectId === projectId ? storedCad.drawing : undefined;
    const cadFloorPlanCrop = projectCadDrawing?.floorPlanCrop;
    useEffect(() => {
        if (!projectId) return;
        let active = true;
        const refresh = () => {
            void loadProjectCadDrawing(projectId).then((drawing) => {
                if (active) setStoredCad((current) => current?.projectId === projectId && current.drawing?.revision === drawing?.revision
                    ? current : { projectId, drawing });
            }).catch(() => {});
        };
        refresh();
        const unsubscribe = subscribeToProjectCadDrawing(projectId, refresh);
        window.addEventListener("focus", refresh);
        return () => {
            active = false;
            unsubscribe();
            window.removeEventListener("focus", refresh);
        };
    }, [projectId]);
    useEffect(() => {
        for (const [id, asset] of pendingAssetsRef.current) {
            if (asset.projectId !== projectId || imageAssets.some((item) => item.assetId === id)) pendingAssetsRef.current.delete(id);
        }
    }, [imageAssets, projectId]);
    const [stage, setStageState] = useState(0); const [floorPlanId, setFloorPlanId] = useState(""); const [style, setStyle] = useState("");
    const stageRef = useRef(stage);
    const setStage = useCallback((value: number) => { stageRef.current = value; setStageState(value); }, []);
    const [storedRooms, setRoomState] = useState<Room[]>([createDefaultRoom()]);
    const storedRoomsRef = useRef(storedRooms);
    const cadBoundaries = useMemo(() => cadRoomBoundaries(projectCadDrawing, floorPlanId), [projectCadDrawing, floorPlanId]);
    const cadBoundaryRoomIds = useMemo(() => new Set(cadBoundaries.keys()), [cadBoundaries]);
    const cadBoundariesRef = useRef(cadBoundaries);
    cadBoundariesRef.current = cadBoundaries;
    const rooms = useMemo(() => storedRooms.map((room) => roomWithCadBoundary(room, cadBoundaries.get(room.id))), [storedRooms, cadBoundaries]);
    const roomsRef = useRef(rooms);
    roomsRef.current = rooms;
    const knownFurniture = useMemo(() => projectFurnitureReferences(rooms), [rooms]);
    // Tool steps can run before React renders the preceding state update.
    const setRooms = useCallback((update: SetStateAction<Room[]>) => {
        const next = typeof update === "function" ? update(storedRoomsRef.current) : update;
        storedRoomsRef.current = next;
        roomsRef.current = next.map((room) => roomWithCadBoundary(room, cadBoundariesRef.current.get(room.id)));
        setRoomState(next);
    }, []);
    const [roomSuggestions, setRoomSuggestions] = useState<InteriorRoomSuggestion[]>([]);
    const [appliedCadRoomScanId, setAppliedCadRoomScanId] = useState<string>();
    const [cadPlanWorkspaces, setCadPlanWorkspaces] = useState<CadPlanWorkspace[]>([]);
    const [birdseyeAssetId, setBirdseyeAssetId] = useState<string>();
    const [birdseyeCandidates, setBirdseyeCandidateState] = useState<InteriorCandidate[]>([]);
    const birdseyeCandidatesRef = useRef(birdseyeCandidates);
    const setBirdseyeCandidates = (update: SetStateAction<InteriorCandidate[]>) => {
        const next = typeof update === "function" ? update(birdseyeCandidatesRef.current) : update;
        birdseyeCandidatesRef.current = next;
        setBirdseyeCandidateState(next);
    };
    const [wholeHomeAssetId, setWholeHomeAssetId] = useState<string>();
    const [wholeHomeCandidates, setWholeHomeCandidateState] = useState<InteriorCandidate[]>([]);
    const wholeHomeCandidatesRef = useRef(wholeHomeCandidates);
    const setWholeHomeCandidates = (update: SetStateAction<InteriorCandidate[]>) => {
        const next = typeof update === "function" ? update(wholeHomeCandidatesRef.current) : update;
        wholeHomeCandidatesRef.current = next;
        setWholeHomeCandidateState(next);
    };
    const [cadPlan, setCadPlan] = useState<DxfFloorPlan>();
    const [cadReference, setCadReference] = useState<InteriorWorkflowState["cadReference"]>();
    const [floorPlanLayouts, setFloorPlanLayouts] = useState<FloorPlanLayout[]>([]);
    const [planEditor, setPlanEditor] = useState<{ roomId?: string }>();
    const [readyProjectId, setReadyProjectId] = useState<string>();
    const [locationEditor, setLocationEditor] = useState<{ roomId: string; mode?: RoomLocationMode }>();
    const locatingRoomId = locationEditor?.roomId;
    const openLocationEditor = useCallback((roomId: string, mode?: RoomLocationMode) => setLocationEditor({ roomId, mode }), []);
    const [pendingRefinement, setPendingRefinement] = useState<InteriorWorkflowState["pendingRefinement"]>();
    const [refinementTarget, setRefinementTarget] = useState<InteriorRefinementTarget>();
    const [savingRefinement, setSavingRefinement] = useState(false);
    const [snapshots, setSnapshots] = useState<InteriorSchemeSnapshot[]>([]);
    const [workingCopyName, setWorkingCopyName] = useState<string>();
    const [sourceSnapshotId, setSourceSnapshotId] = useState<string>();
    const [imageSettings, setImageSettings] = useState<InteriorImageGenerationSettings>({ model: imageModel, quality: "auto", size: "1:1", count: "1", background: "" });
    const [referenceAssetIds, setReferenceAssetIds] = useState<string[]>([]);
    const [assistantMaterials, setAssistantMaterials] = useState<InteriorAssistantAttachment[]>([]);
    const assistantMaterialsScopeRef = useRef<{ projectId: string } | null>(null);
    const assistantMaterialsProjectRef = useRef(projectId);
    assistantMaterialsProjectRef.current = projectId;
    const [documentDraft, setDocumentState] = useState<InteriorDesignDocument>();
    const documentDraftRef = useRef(documentDraft);
    const setDocumentDraft = useCallback((document: InteriorDesignDocument | undefined) => {
        documentDraftRef.current = document;
        setDocumentState(document);
    }, []);
    const documentDirtyRef = useRef(false);
    const documentSaveRetryRef = useRef<InteriorDesignDocument | undefined>(undefined);
    const [saveFailed, setSaveFailed] = useState(false);
    const [working, setBusy] = useState(false);
    const [{ message: error, kind: errorKind, resultUrl }, setWorkflowError] = useState<{ message: string; kind?: "roomDetection" | "roomLayout" | "furnitureMatching" | "roomInput" | "roomGateway" | "roomSave"; resultUrl?: string }>({ message: "" });
    const roomDetection = errorKind === "roomDetection";
    const furnitureMatching = errorKind === "furnitureMatching";
    const roomLayoutError = errorKind === "roomLayout";
    const setError = useCallback((message: string, kind?: typeof errorKind, resultUrl?: string) => setWorkflowError({ message, kind, resultUrl }), []);
    const controllerRef = useRef<AbortController | null>(null);
    const [workingDetail, setWorkingDetail] = useState("");
    const busy = working || savingRefinement;
    const [leftTab, setLeftTab] = useState<"project" | "assets">("project");
    const [inspector, setInspector] = useState<"project" | "object" | "assistant">("project");
    const [activeRoomId, setActiveRoomIdState] = useState<string>();
    const activeRoomIdRef = useRef(activeRoomId);
    const setActiveRoomId = useCallback((value: string | undefined) => { activeRoomIdRef.current = value; setActiveRoomIdState(value); }, []);
    const [documentOpen, setDocumentOpen] = useState(false);
    const [cadOpen, setCadOpen] = useState(false);
    const [candidatesOpen, setCandidatesOpen] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [refinementSelection, setRefinementSelection] = useState<{ sourceId?: string; resultId?: string }>();
    const handledSelectionRef = useRef("");
    const [rightPanelRequest, setRightPanelRequest] = useState(0);
    const backupInputRef = useRef<HTMLInputElement>(null);
    const floorPlan = imageAssets.find((asset) => asset.assetId === floorPlanId);
    const floorPlanAnnotations = useMemo(() => getFloorPlanAnnotations(rooms, floorPlanId), [rooms, floorPlanId]);
    const selectedCadReference = cadReference?.assetId === floorPlanId ? cadReference : undefined;
    const floorPlanNote = [
        selectedCadReference ? `输入户型图是设计师采用的 DXF 线稿，来源图层：${selectedCadReference.layer || "全部图层"}。线稿只包含可解析图元，缺失结构请保持未知。` : "",
        projectCadDrawing?.registration?.source === "cad-crop" && projectCadDrawing.registration.floorPlanId === floorPlanId
            ? "输入户型图来自设计师在 CAD 模型空间圈选的二维线稿，缺失结构请保持未知。" : "",
        "请自动判断这张户型图是否包含家具布置符号。若有，家具顶视符号表示家具类别、可见数量、所在房间及相对位置/朝向，不是墙体、门窗或房间边界；若没有，不要假设家具已确定。图纸尺寸仅供大致比例参考，不是精确家具坐标。",
    ].filter(Boolean).join(" ");
    const findAsset = (id: string) => imageAssetsRef.current.find((asset) => asset.assetId === id) || pendingAssetsRef.current.get(id);
    const getAvailableIds = () => new Set([...imageAssetsRef.current.map((asset) => asset.assetId), ...pendingAssetsRef.current.keys()]);
    const availableIds = getAvailableIds();
    const currentPlanLayout = floorPlanLayouts.find((layout) => layout.floorPlanId === floorPlanId);
    const getPlanEntities = (room: Room, layout = currentPlanLayout) => floorPlan?.kind === "IMAGE" && isRoomLocationValid(room.location, floorPlanId)
        ? planRoomEntities(layout, room.location.points, floorPlan.width, floorPlan.height) : [];
    const getPlanRevision = (room: Room, layout = currentPlanLayout) => room.useFloorPlanLayout ? layout?.revision : undefined;
    const birdKey = JSON.stringify([birdseyeInputKey(floorPlanId, style), referenceAssetIds]);
    const adoptedBird = currentCandidate(birdseyeCandidates, birdseyeAssetId, birdKey, availableIds);
    const roomKey = (room: Room, refs = referenceAssetIds, layout = currentPlanLayout,
        cadRevision: string | null | undefined = roomCadRevision(projectCadDrawing, room, floorPlanId)) => {
        const revision = getPlanRevision(room, layout);
        return JSON.stringify([roomInputKey(floorPlanId, style, undefined, room), refs,
            ...(room.useFloorPlanLayout ? [revision ?? null] : []), ...(cadRevision ? [{ cadRevision }] : [])]);
    };
    const roomReady = (room: Room) => Boolean(room.name.trim() && room.type.trim() && isRoomLocationValid(room.location, floorPlanId));
    const adoptedRoom = (room: Room) => roomReady(room) ? currentCandidate(room.candidates, room.resultAssetId, roomKey(room), getAvailableIds()) : undefined;
    const roomStatus = (room: Room) => adoptedRoom(room) ? "已采用" : !room.name.trim() || !room.type.trim() ? "待填写" : !isRoomLocationValid(room.location, floorPlanId) ? "待设置位置" : room.candidates?.some((candidate) => currentCandidate([candidate], candidate.assetId, roomKey(room), getAvailableIds())) ? "候选待采用" : "可开始生图";
    const adoptedRooms = rooms.map((room) => ({ room, candidate: adoptedRoom(room) }));
    const wholeHomeKeyForRooms = (items: Room[]) => JSON.stringify([wholeHomeInputKey(floorPlanId, style, undefined, items.map((room) => adoptedRoom(room)?.assetId || "")), referenceAssetIds]);
    const wholeHomeKey = wholeHomeKeyForRooms(rooms);
    const adoptedWholeHome = currentCandidate(wholeHomeCandidates, wholeHomeAssetId, wholeHomeKey, availableIds);
    const canGenerateWholeHome = Boolean(floorPlan && rooms.length && adoptedRooms.every(({ candidate }) => candidate));
    const missingDeliverables = [...(!floorPlan ? ["户型图"] : []), ...(!adoptedWholeHome ? ["全屋鸟瞰汇总"] : []), ...adoptedRooms.filter(({ candidate }) => !candidate).map(({ room }) => room.name || "未命名房间"), ...(!rooms.length ? ["房间清单"] : [])];
    const documentTitle = `${projectTitle}${workingCopyName ? ` · ${workingCopyName}` : ""}-${missingDeliverables.length ? "设计草案" : "设计文档"}`;
    const workingState = useMemo<InteriorWorkingState>(() => ({ stage, activeRoomId, floorPlanId, style, rooms: storedRooms, birdseyeAssetId, birdseyeCandidates, wholeHomeAssetId, wholeHomeCandidates, cadPlan, cadReference, workingCopyName, sourceSnapshotId, imageSettings, referenceAssetIds, floorPlanLayouts }), [stage, activeRoomId, floorPlanId, style, storedRooms, birdseyeAssetId, birdseyeCandidates, wholeHomeAssetId, wholeHomeCandidates, cadPlan, cadReference, workingCopyName, sourceSnapshotId, imageSettings, referenceAssetIds, floorPlanLayouts]);
    const imageConfig = useMemo<CanvasGenerationConfig>(() => ({ ...defaultCanvasGenerationPreferences, ...imageSettings, model: imageSettings.model || imageModel, imageModel: imageSettings.model || imageModel }), [imageModel, imageSettings]);
    const perspectiveFrame = parsePixelSize(imageConfig.size) || parseAspectRatio(imageConfig.size) || { width: 1, height: 1 };
    const interiorGenerationPreferences = useMemo<CanvasGenerationPreferences>(() => ({ ...generationPreferences, models: { ...generationPreferences.models, image: generationPreferences.models.image.some((item) => item.value === imageModel) ? generationPreferences.models.image : [...generationPreferences.models.image, { value: imageModel, label: imageModel }] } }), [generationPreferences, imageModel]);
    const imageCount = Math.max(1, Math.min(15, Math.floor(Number(imageSettings.count) || 1)));
    const workflowState = useMemo<InteriorWorkflowState>(() => ({ ...workingState, snapshots, pendingRefinement, document: documentDraft, assistantMaterials, appliedCadRoomScanId, cadPlanWorkspaces }), [workingState, snapshots, pendingRefinement, documentDraft, assistantMaterials, appliedCadRoomScanId, cadPlanWorkspaces]);
    const workflowStateRef = useRef(workflowState);
    workflowStateRef.current = workflowState;
    const selectedImageId = canvasSelection.projectId === projectId && canvasSelection.nodeIds.length === 1 && canvasSelection.imageAssetIds.length === 1 ? canvasSelection.imageAssetIds[0] : undefined;
    const selectedImage = imageAssets.find((asset) => asset.assetId === selectedImageId);
    const assistantCurrentRoom = stage === 4 ? rooms.find((room) => room.id === activeRoomId) || rooms[0] : undefined;
    const previewCamera = assistantCurrentRoom ? getRoomCamera(assistantCurrentRoom, floorPlanId) : undefined;
    const getPreviewCamera = useCallback((roomId: string) => {
        const room = roomsRef.current.find(({ id }) => id === roomId);
        return room ? getRoomCamera(room, floorPlanId) : undefined;
    }, [floorPlanId]);
    const getAssistantAssetRoles = (contextStage = stageRef.current, contextRooms = roomsRef.current, selectedIds: Iterable<string> = canvasSelection.projectId === projectId ? canvasSelection.imageAssetIds : []) => {
        const roles = new Map<string, Set<string>>();
        const add = (assetId: string | undefined, role: string) => {
            if (!assetId) return;
            const values = roles.get(assetId) || new Set<string>();
            values.add(role);
            roles.set(assetId, values);
        };
        const activeRoom = contextStage === 4 ? contextRooms.find((room) => room.id === activeRoomIdRef.current) || contextRooms[0] : undefined;
        const currentAdoptedBird = currentCandidate(birdseyeCandidatesRef.current, birdseyeAssetId, birdKey, getAvailableIds());
        const currentAdoptedWholeHome = currentCandidate(wholeHomeCandidatesRef.current, wholeHomeAssetId, wholeHomeKeyForRooms(contextRooms), getAvailableIds());
        add(floorPlanId, "户型图（AI 判断家具布置符号）");
        referenceAssetIds.forEach((id) => add(id, "全屋设计参考"));
        if (contextStage === 0) Object.entries(assetTags).forEach(([id, tags]) => { if (tags.length) add(id, "已标记素材"); });
        if (contextStage === 3) {
            add(currentAdoptedBird?.assetId, "已采用全屋概念草案");
            birdseyeCandidatesRef.current.forEach((candidate) => add(candidate.assetId, "全屋概念草案候选"));
        }
        if (activeRoom) {
            add(adoptedRoom(activeRoom)?.assetId, `${activeRoom.name}已采用效果图`);
            (activeRoom.candidates || []).forEach((candidate) => add(candidate.assetId, `${activeRoom.name}候选`));
            activeRoom.referenceAssetIds.forEach((id) => add(id, `${activeRoom.name}家具参考`));
        }
        if (contextStage === 5) {
            add(currentAdoptedBird?.assetId, "已采用全屋概念草案");
            contextRooms.forEach((room) => add(adoptedRoom(room)?.assetId, `${room.name}已采用效果图`));
            add(currentAdoptedWholeHome?.assetId, "已采用全屋鸟瞰汇总");
            wholeHomeCandidatesRef.current.forEach((candidate) => add(candidate.assetId, "全屋汇总候选"));
        }
        for (const id of selectedIds) add(id, "当前选区");
        const snapshot = getAgentContext()?.snapshot;
        const selectedNodes = snapshot?.nodes.filter((node) => snapshot.selectedNodeIds.includes(node.id)) || [];
        selectedNodes.forEach((node) => [node.metadata?.assetId, ...(node.metadata?.images || []).filter((image: { status: string }) => image.status === "success").map((image: { assetId?: string }) => image.assetId)].forEach((id) => add(id, "当前选区节点")));
        return roles;
    };
    const assistantAssetRoles = getAssistantAssetRoles(stage, rooms);
    const getAssistantVisualAssets = (contextStage: number, items: CanvasProjectAsset[], rolesByAsset: Map<string, Set<string>>) => items.filter((asset) => {
        const roles = rolesByAsset.get(asset.assetId);
        return roles && (contextStage !== 0 || asset.assetId === floorPlanId || roles.size > 1 || !roles.has("已标记素材"));
    });
    const assistantVisualAssets = getAssistantVisualAssets(stage, imageAssets, assistantAssetRoles);
    const selectionContext = useMemo(() => selectedImageId ? resolveInteriorSelection(selectedImageId, { floorPlanId, birdseyeCandidates, wholeHomeCandidates, rooms }, projectNodes, projectConnections) : undefined, [selectedImageId, floorPlanId, birdseyeCandidates, wholeHomeCandidates, rooms, projectNodes, projectConnections]);
    useEffect(() => {
        if (readyProjectId !== projectId || canvasSelection.projectId !== projectId) return;
        const identity = JSON.stringify([canvasSelection, selectionContext?.kind, selectionContext?.kind === "design" ? selectionContext.owners.map(({ target, candidate }) => [target, candidate.assetId]) : null]);
        if (handledSelectionRef.current === identity) return;
        handledSelectionRef.current = identity;
        if (canvasSelection.source === "command") return;
        if (!canvasSelection.nodeIds.length) {
            setInspector("project");
            return;
        }
        setInspector("object");
        setRightPanelRequest((request) => request + 1);
        if (selectionContext?.kind === "floor-plan") { setStage(0); setActiveRoomId(undefined); }
        if (selectionContext?.kind === "design" && selectionContext.owners.length === 1) {
            const { target } = selectionContext.owners[0];
            setStage(target.kind === "birdseye" ? 3 : target.kind === "whole-home" ? 5 : 4);
            setActiveRoomId(target.kind === "room" ? target.roomId : undefined);
        }
    }, [canvasSelection, projectId, readyProjectId, selectionContext]);
    const locatingRoom = rooms.find((room) => room.id === locatingRoomId);
    const locatingCadBoundary = locatingRoom && cadBoundaries.get(locatingRoom.id);
    const refinementRoom = refinementTarget?.kind === "room" ? rooms.find((room) => room.id === refinementTarget.roomId) : undefined;
    const refinementCandidates = refinementTarget?.kind === "birdseye" ? birdseyeCandidates : refinementTarget?.kind === "whole-home" ? wholeHomeCandidates : refinementRoom?.candidates || [];
    const refinementKey = refinementTarget?.kind === "birdseye" ? birdKey : refinementTarget?.kind === "whole-home" ? wholeHomeKey : refinementRoom ? roomKey(refinementRoom) : "";
    const excludedRefinements = new Set([floorPlanId, ...birdseyeCandidates.map((candidate) => candidate.assetId), ...wholeHomeCandidates.map((candidate) => candidate.assetId), ...rooms.flatMap((room) => (room.candidates || []).map((candidate) => candidate.assetId))]);
    const getCadLocation = (room: Room) => {
        if (!floorPlan || !cadPlan || selectedCadReference?.planId !== cadPlan.id || room.cadSource?.planId !== cadPlan.id) return;
        const outline = cadPlan.outlines.find((item) => item.id === room.cadSource?.candidateId && (!selectedCadReference.layer || item.layer === selectedCadReference.layer));
        if (!outline) return;
        const location = locateCadRoom(cadPlan, outline, floorPlan.assetId, floorPlan.width, floorPlan.height);
        return isRoomLocationValid(location, floorPlan.assetId) ? location : undefined;
    };
    useEffect(() => {
        let active = true;
        workflowScopeRef.current = workflowScope;
        const materialScope = { projectId };
        assistantMaterialsScopeRef.current = materialScope;
        importedAssistantAttachmentsRef.current.clear();
        furnitureSearchResultsRef.current.clear();
        furnitureSearchResultsForRequestRef.current.clear();
        importedFurnitureRef.current.clear();
        setFurnitureMatchPreview(undefined);
        setRoomGenerationPreview(undefined);
        setReadyProjectId(undefined);
        controllerRef.current?.abort();
        controllerRef.current = null;
        setBusy(false);
        setWorkingDetail("");
        setError("");
        setStage(0);
        setFloorPlanId("");
        setStyle("");
        setRooms([createDefaultRoom()]);
        setRoomSuggestions([]);
        setAppliedCadRoomScanId(undefined);
        setCadPlanWorkspaces([]);
        setBirdseyeAssetId(undefined);
        setBirdseyeCandidates([]);
        setWholeHomeAssetId(undefined);
        setWholeHomeCandidates([]);
        setCadPlan(undefined);
        setCadReference(undefined);
        setFloorPlanLayouts([]);
        setPlanEditor(undefined);
        setLocationEditor(undefined);
        setPendingRefinement(undefined);
        setRefinementTarget(undefined);
        setSavingRefinement(false);
        setSnapshots([]);
        setWorkingCopyName(undefined);
        setSourceSnapshotId(undefined);
        setImageSettings({ model: imageModel, quality: "auto", size: "1:1", count: "1", background: "" });
        setReferenceAssetIds([]);
        setAssistantMaterials([]);
        setDocumentDraft(undefined);
        documentDirtyRef.current = false;
        documentSaveRetryRef.current = undefined;
        setSaveFailed(false);
        setActiveRoomId(undefined);
        setDocumentOpen(false);
        setCadOpen(false);
        setCandidatesOpen(false);
        setHistoryOpen(false);
        setRefinementSelection(undefined);
        handledSelectionRef.current = "";
        setInspector("project");
        if (!projectId) return;
        void loadInteriorWorkflow(projectId).then((saved) => {
            if (!active) return;
            if (saved) {
                setStage(saved.stage === 3 ? 0 : saved.stage);
                setActiveRoomId(saved.activeRoomId);
                setFloorPlanId(saved.floorPlanId || "");
                setStyle(saved.style || "");
                setRooms(saved.rooms || []);
                setAppliedCadRoomScanId(saved.appliedCadRoomScanId);
                setCadPlanWorkspaces(saved.cadPlanWorkspaces ?? []);
                setBirdseyeAssetId(saved.birdseyeAssetId);
                setBirdseyeCandidates(saved.birdseyeCandidates || []);
                setWholeHomeAssetId(saved.wholeHomeAssetId);
                setWholeHomeCandidates(saved.wholeHomeCandidates || []);
                setCadPlan(saved.cadPlan);
                setCadReference(saved.cadReference);
                setFloorPlanLayouts(saved.floorPlanLayouts || []);
                setPendingRefinement(saved.pendingRefinement);
                setSnapshots(saved.snapshots || []);
                setWorkingCopyName(saved.workingCopyName);
                setSourceSnapshotId(saved.sourceSnapshotId);
                setImageSettings({ model: imageModel, quality: "auto", size: "1:1", count: "1", background: "", ...saved.imageSettings });
                setReferenceAssetIds(saved.referenceAssetIds || []);
                setAssistantMaterials((saved.assistantMaterials || []).filter((item) => item.status === "ready"));
                setDocumentDraft(saved.document ? attachInteriorDocumentWorkflowRefs(saved.document, saved) : undefined);
                documentDirtyRef.current = Boolean(saved.document);
            }
            setReadyProjectId(projectId);
        }).catch(() => {
            if (active) setError("本地工作流读取失败，请重新打开；为保护已有记录，本次不自动保存。");
        });
        return () => {
            active = false;
            if (workflowScopeRef.current === workflowScope) workflowScopeRef.current = null;
            if (assistantMaterialsScopeRef.current === materialScope) assistantMaterialsScopeRef.current = null;
        };
    }, [projectId, imageModel]);
    useEffect(() => () => controllerRef.current?.abort(), [projectId]);
    useEffect(() => {
        const scan = projectCadDrawing?.roomScan;
        if (readyProjectId !== projectId || !scan || scan.id === appliedCadRoomScanId || projectCadDrawing?.registration?.floorPlanId !== floorPlanId) return;
        setRooms((current) => roomsFromCadScan(current, floorPlanId, scan));
        setAppliedCadRoomScanId(scan.id);
    }, [projectId, readyProjectId, projectCadDrawing, floorPlanId, appliedCadRoomScanId, setRooms]);
    useEffect(() => {
        if (readyProjectId !== projectId) return;
        let active = true;
        void saveInteriorWorkflow(projectId, workflowState).then(() => {
            if (active) setSaveFailed(false);
        }).catch(() => {
            if (active) setSaveFailed(true);
        });
        return () => { active = false; };
    }, [projectId, readyProjectId, workflowState]);
    const goRefine = async (target: InteriorRefinementTarget, source: InteriorCandidate) => {
        const targetRoom = target.kind === "room" ? rooms.find((room) => room.id === target.roomId) : undefined;
        if (target.kind === "room" && (!targetRoom || !roomReady(targetRoom))) return;
        const key = target.kind === "birdseye" ? birdKey : target.kind === "whole-home" ? wholeHomeKey : targetRoom ? roomKey(targetRoom) : "";
        if (busy || controllerRef.current || !currentCandidate([source], source.assetId, key, availableIds)) return;
        setRefinementSelection(undefined);
        const pending = { target, sourceAssetId: source.assetId };
        const controller = new AbortController();
        controllerRef.current = controller;
        setSavingRefinement(true); setError("");
        try {
            await saveInteriorWorkflow(projectId, { ...workflowState, pendingRefinement: pending });
            controller.signal.throwIfAborted();
            setPendingRefinement(pending);
            setCandidatesOpen(false);
            const asset = findAsset(source.assetId);
            if (asset) onOpenCanvas(asset);
        } catch (cause) {
            if (!controller.signal.aborted) { setSaveFailed(true); setError("精修进度保存失败，请检查浏览器存储空间后重试。"); }
        } finally {
            if (controllerRef.current === controller) { controllerRef.current = null; setSavingRefinement(false); }
        }
    };
    const addRefinement = (sourceId: string, resultId: string, note: string, manualConfirmed: boolean) => {
        if (!refinementTarget || busy || savingRefinement) return;
        const target = refinementTarget;
        if (target.kind === "room" && (!refinementRoom || !roomReady(refinementRoom))) { setError("请先补充房间名称、类型和户型位置，再归入精修结果。"); return; }
        const source = refinementCandidates.find((candidate) => candidate.assetId === sourceId);
        const result = findAsset(resultId);
        if (!source || !result || result.projectId !== projectId || excludedRefinements.has(resultId)) { setError("候选或精修结果已不可用，请重新选择。"); return; }
        try {
            const snapshot = getProject(projectId);
            const nodes = snapshot?.nodes || projectNodes;
            const linked = refinementAssetIds(sourceId, nodes, snapshot?.connections || projectConnections).has(resultId);
            if (!linked && !manualConfirmed) throw new Error("未找到来源关系，请确认这张图片是所选方案的精修结果。");
            const node = nodes.find((item) => item.metadata?.assetId === resultId || item.metadata?.images?.some((image: { assetId?: string; status: string }) => image.assetId === resultId && image.status === "success"));
            const candidate = createRefinementCandidate(source, resultId, refinementKey, refinementCandidates, availableIds, { sourceAssetId: sourceId, nodeId: node?.id, relation: linked ? "recorded" : "manual", note }, node?.metadata?.model || "", { editMetadata: node?.metadata });
            if (target.kind === "birdseye") setBirdseyeCandidates((items) => [...items, candidate]);
            else if (target.kind === "whole-home") setWholeHomeCandidates((items) => [...items, candidate]);
            else setRooms((items) => items.map((room) => room.id === target.roomId ? { ...room, candidates: [...(room.candidates || []), candidate] } : room));
            setPendingRefinement(undefined);
            setRefinementSelection(undefined);
            setRefinementTarget(undefined);
            setError("");
        } catch (cause) { setError(cause instanceof Error ? cause.message : "精修结果加入失败，请重试。"); }
    };
    const adoptBird = (candidate: InteriorCandidate) => {
        if (busy || !currentCandidate([candidate], candidate.assetId, birdKey, availableIds)) return;
        setBirdseyeAssetId(candidate.assetId);
    };
    const adoptWholeHome = (candidate: InteriorCandidate) => {
        if (busy || !canGenerateWholeHome || !currentCandidate([candidate], candidate.assetId, wholeHomeKey, availableIds)) return;
        setWholeHomeAssetId(candidate.assetId);
    };
    const adoptRoom = (room: Room, candidate: InteriorCandidate) => {
        if (busy || !roomReady(room) || !currentCandidate([candidate], candidate.assetId, roomKey(room), availableIds)) return;
        setRooms((items) => items.map((item) => item.id === room.id ? { ...item, resultAssetId: candidate.assetId } : item));
    };
    const workflowWithFloorPlan = (current: InteriorWorkflowState, assetId: string, drawing = projectCadDrawing): InteriorWorkflowState => {
        const variants = projectCadPlanVariants(drawing);
        const saved = current.cadPlanWorkspaces ?? [];
        const previousIsCad = variants.some(({ registration }) => registration?.floorPlanId === current.floorPlanId);
        const nextIsCad = variants.some(({ registration }) => registration?.floorPlanId === assetId);
        const target = saved.find(({ floorPlanId }) => floorPlanId === assetId);
        const workspaces = saved.filter(({ floorPlanId }) => floorPlanId !== current.floorPlanId && floorPlanId !== assetId);
        if (previousIsCad) workspaces.push({
            floorPlanId: current.floorPlanId, rooms: current.rooms, activeRoomId: current.activeRoomId,
            birdseyeAssetId: current.birdseyeAssetId, wholeHomeAssetId: current.wholeHomeAssetId,
            appliedCadRoomScanId: current.appliedCadRoomScanId,
        });
        const rooms = target?.rooms ?? (previousIsCad && nextIsCad ? [] : current.rooms.map((room) => ({
            ...room, resultAssetId: undefined, location: undefined, camera: undefined, furniturePlan: undefined,
            furniturePlanSource: undefined, layoutAnalysis: undefined, cameraReferenceAssetId: undefined,
        })));
        return {
            ...current, floorPlanId: assetId, rooms, cadPlanWorkspaces: workspaces,
            activeRoomId: target?.activeRoomId ?? rooms[0]?.id,
            appliedCadRoomScanId: target?.appliedCadRoomScanId,
            referenceAssetIds: current.referenceAssetIds?.filter((id) => id !== assetId),
            birdseyeAssetId: target?.birdseyeAssetId, wholeHomeAssetId: target?.wholeHomeAssetId,
        };
    };
    const selectFloorPlan = (assetId: string, next = workflowWithFloorPlan(workflowStateRef.current, assetId)) => {
        if (assetId === workflowStateRef.current.floorPlanId) return;
        setFloorPlanId(assetId);
        setActiveRoomId(next.activeRoomId);
        setAppliedCadRoomScanId(next.appliedCadRoomScanId);
        setCadPlanWorkspaces(next.cadPlanWorkspaces ?? []);
        setRoomSuggestions([]);
        if (roomDetection) setError("");
        setReferenceAssetIds(next.referenceAssetIds ?? []);
        setBirdseyeAssetId(next.birdseyeAssetId);
        setWholeHomeAssetId(next.wholeHomeAssetId);
        setRooms(next.rooms);
    };
    const handleAdoptProjectCadFloorPlan = async () => {
        if (!cadFloorPlanCrop || busy || controllerRef.current) return;
        const controller = new AbortController();
        const { signal } = controller;
        controllerRef.current = controller;
        setBusy(true); setError("");
        setWorkingDetail("正在采用 CAD 户型…");
        try {
            const adopt = async () => {
                assertCurrentWorkflowProject(signal);
                const drawing = await loadProjectCadDrawing(projectId);
                if (!drawing || drawing.floorPlanCrop?.id !== cadFloorPlanCrop.id) throw new Error("CAD 圈选范围已改变，请重新选择。");
                const crop = drawing.floorPlanCrop;
                const registeredId = drawing.adoptedFromRevision ? drawing.registration?.floorPlanId : undefined;
                const existing = (registeredId && findAsset(registeredId)) || imageAssetsRef.current.find((asset) =>
                    asset.kind === "IMAGE" && asset.name === crop.name && asset.width === crop.width && asset.height === crop.height);
                if (!existing) {
                    const snapshot = await canvasDemoPersistence.load();
                    assertCurrentWorkflowProject(signal);
                    if (snapshot?.assets.some((asset) => asset.projectId === projectId && asset.kind === "IMAGE"
                        && (asset.assetId === registeredId || asset.name === crop.name))) {
                        throw new Error("这张 CAD 户型已由另一个画布窗口导入，请刷新当前画布后再采用。");
                    }
                }
                const asset = existing || await importImage(projectId, new File([crop.content], crop.name, { type: "image/png" }), signal);
                assertCurrentWorkflowProject(signal);
                if (asset.kind !== "IMAGE" || asset.width !== crop.width || asset.height !== crop.height) {
                    throw new Error("CAD 户型图片尺寸与配准不一致，请在 CAD 中重新圈选。");
                }
                if (!existing) pendingAssetsRef.current.set(asset.assetId, asset);
                await flushAssetPersistence();
                assertCurrentWorkflowProject(signal);
                const saved = await adoptProjectCadFloorPlan(projectId, drawing, asset.assetId);
                assertCurrentWorkflowProject(signal);
                const current = workflowStateRef.current;
                if (current.floorPlanId !== asset.assetId) {
                    const next = workflowWithFloorPlan(current, asset.assetId, saved);
                    await saveInteriorWorkflow(projectId, next);
                    assertCurrentWorkflowProject(signal);
                    selectFloorPlan(asset.assetId, next);
                    setSaveFailed(false);
                }
                setStoredCad({ projectId, drawing: saved });
            };
            if (navigator.locks) await navigator.locks.request(`canvas-cad-floor-plan:${projectId}`, { signal }, adopt);
            else await adopt();
        } catch (cause) {
            if (!signal.aborted && isCurrentWorkflowProject()) setError(cause instanceof Error ? cause.message : "无法采用 CAD 户型，请重试。");
        } finally {
            if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); setWorkingDetail(""); }
        }
    };
    const detectRooms = async (addDirectly = false) => {
        if (!floorPlan || (!addDirectly && busy) || savingRefinement || controllerRef.current) {
            if (addDirectly) throw new Error("请先选择户型图，并等待当前操作完成。");
            return;
        }
        const sourceFloorPlanId = floorPlanId;
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        setWorkingDetail("正在识别户型中的房间和范围…");
        try {
            const imageDataUrl = await readInteriorAssetDataUrl(floorPlan.url, controller.signal);
            const suggestions = await detectInteriorRooms({ imageDataUrl }, controller.signal);
            assertCurrentWorkflowProject(controller.signal);
            if (sourceFloorPlanId !== workflowStateRef.current.floorPlanId) throw new Error("户型图已切换，已取消旧户型的识别结果。");
            const nameCounts = new Map<string, number>();
            suggestions.forEach(({ name }) => nameCounts.set(name.trim(), (nameCounts.get(name.trim()) || 0) + 1));
            const prepared = suggestions.map((room, index) => nameCounts.get(room.name.trim())! > 1 ? { ...room, name: `${room.name.trim()}（${room.locationHint || `空间 ${index + 1}`}）` } : room);
            if (addDirectly) {
                const existingNames = new Set(roomsRef.current.map((room) => room.name.trim().toLocaleLowerCase()));
                const additions = prepared.filter((room) => !existingNames.has(room.name.trim().toLocaleLowerCase()));
                if (!additions.length) throw new Error("识别到的房间已全部存在，没有重复添加。");
                const next = additions.map((suggestion) => createSuggestedRoom(suggestion, sourceFloorPlanId));
                setRooms((items) => [...items, ...next]);
                setStage(4); setActiveRoomId(next[0].id); setInspector("assistant");
                return;
            }
            setRoomSuggestions(prepared);
        } catch (cause) {
            const error = cause instanceof Error ? cause : new Error("户型房间识别失败，请重试。");
            if (!controller.signal.aborted && isCurrentWorkflowProject()) setError(error.message, "roomDetection");
            if (addDirectly) throw controller.signal.aborted ? new Error("户型识别已取消，未加入房间。") : error;
        } finally {
            if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); setWorkingDetail(""); }
        }
    };
    const applyRoomSuggestions = (suggestions: ReviewedRoomSuggestion[]) => {
        const next = suggestions.filter(({ updateRoomId }) => !updateRoomId).map((suggestion) => createSuggestedRoom(suggestion, floorPlanId));
        const updates = new Map(suggestions.flatMap(({ updateRoomId, points }) => updateRoomId && points ? [[updateRoomId, points] as const] : []));
        setRooms((items) => [...items.map((room): Room => {
            const points = updates.get(room.id);
            if (!points || cadBoundariesRef.current.has(room.id) || (room.location && (room.location.origin !== "ai" || room.location.floorPlanId !== floorPlanId))
                || JSON.stringify(room.location?.points) === JSON.stringify(points)) return room;
            return {
                ...room, location: { floorPlanId, origin: "ai", points }, layoutAnalysis: undefined, resultAssetId: undefined,
                ...(room.furniturePlanSource !== "manual" ? { furniturePlan: undefined, furniturePlanSource: undefined } : {}),
            };
        }), ...next]);
        setRoomSuggestions([]);
        openSection(4, next[0]?.id ?? updates.keys().next().value, false);
    };
    const changeCadPlan = (next?: DxfFloorPlan) => {
        if (selectedCadReference) selectFloorPlan("");
        setCadReference(undefined);
        setCadPlan(next);
        setRooms((items) => items.map((room) => room.cadSource ? { ...room, cadSource: undefined, location: undefined, camera: undefined, resultAssetId: undefined, furniturePlan: undefined, furniturePlanSource: undefined, layoutAnalysis: undefined } : room));
    };
    const adoptCadFloorPlan = async (layer: string | undefined, size: DxfPreviewSize) => {
        if (!cadPlan || busy || controllerRef.current) return;
        if (cadReference?.planId === cadPlan.id && cadReference.layer === layer && findAsset(cadReference.assetId)) {
            selectFloorPlan(cadReference.assetId);
            return;
        }
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        try {
            const file = await createDxfFloorPlanImage(cadPlan, layer, size);
            controller.signal.throwIfAborted();
            const asset = await importImage(projectId, file, controller.signal);
            controller.signal.throwIfAborted();
            setCadReference({ planId: cadPlan.id, assetId: asset.assetId, layer, fileName: cadPlan.fileName, skippedEntities: cadPlan.skippedEntities });
            selectFloorPlan(asset.assetId);
        } catch (cause) {
            if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "DXF 户型图保存失败，请重试。");
        } finally {
            if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); }
        }
    };
    const addCadRoom = (candidate: DxfOutline) => {
        if (!cadPlan) return;
        const room: Room = { ...createDefaultRoom(`房间 ${rooms.length + 1}`, "其他"), cadSource: { planId: cadPlan.id, candidateId: candidate.id } };
        const location = getCadLocation(room);
        setRooms((items) => items.some((room) => room.cadSource?.planId === cadPlan.id && room.cadSource.candidateId === candidate.id) ? items : [
            ...items,
            { ...room, ...(location ? { location } : {}) },
        ]);
    };
    const appendGeneratedAsset = async (dataUrl: string, name: string, sourceId: string, prompt: string, signal: AbortSignal) => {
        assertCurrentWorkflowProject(signal);
        const file = await readInteriorResultImage(dataUrl, name, signal);
        assertCurrentWorkflowProject(signal);
        const asset = await importImage(projectId, file, signal);
        assertCurrentWorkflowProject(signal);
        if (asset.projectId !== projectId) throw new Error("生成图片不属于当前项目，未回填画布。");
        if (!imageAssetsRef.current.some((item) => item.assetId === asset.assetId)) pendingAssetsRef.current.set(asset.assetId, asset);
        onGeneratedAsset(asset, sourceId, prompt);
        return asset;
    };
    const generateBirdseye = async (fromAssistant = false) => {
        if (!imageGeneration || !floorPlan || !style.trim() || (!fromAssistant && busy) || savingRefinement || controllerRef.current) { if (fromAssistant) throw new Error("当前全屋概念草案条件不完整或工作流正忙。 "); return; } setBusy(true); setError(""); const controller = new AbortController(); controllerRef.current = controller;
        try {
            const prompt = `根据户型图和全屋设计方向生成一张用于室内设计推敲的全屋概念草案。${floorPlanNote}整体风格与要求：${style}。后续图片是设计师选择的全屋风格、材质或家具参考，请提取其关键特征并统一到方案中，不要照搬参考图背景。
镜头与构图必须固定为：完整户型居中的斜俯轴测剖切鸟瞰视角，镜头从房屋上方约 35-45 度倾斜向下，能同时看到地面、墙体内侧和主要家具的立体关系，类似高质量室内建筑可视化的 dollhouse cutaway；保持整套户型完整入画，四周留少量均匀留白，不裁切房间或外墙，不要使用垂直正俯视、平面图、单个房间透视、广角变形或倾斜到看不清墙体的视角。
空间与质感要求：严格保持户型图的外轮廓、墙线、房间相对位置、门窗和主要交通关系，不为了构图改变结构；墙体为浅暖灰或米白，地面和木作使用自然浅木色，材质边界清楚，家具比例合理；使用柔和均匀的自然光、真实但克制的阴影、干净的建筑可视化渲染质感，避免过度锐化、塑料感、厚重黑墙和杂乱装饰。输出一张完整全屋概念图，不要绘制尺寸标注或文字。它只用于确定整体风格和空间关系，不代表精确施工尺寸或家具坐标，最终方案以设计师确认的房间效果图为准。`;
            const extraRefs = referenceAssetIds.map((id) => findAsset(id)).filter(Boolean) as CanvasProjectAsset[];
            if (extraRefs.length !== referenceAssetIds.length) throw new Error("部分全屋参考图已不存在，请重新选择。 ");
            const refs = [floorPlan, ...extraRefs];
            const dataUrls = await Promise.all(refs.map((asset) => readInteriorAssetDataUrl(asset.url, controller.signal)));
            assertCurrentWorkflowProject(controller.signal);
            const references = refs.map((asset, index) => ({ id: asset.assetId, name: asset.name, type: asset.mimeType, dataUrl: dataUrls[index] }));
            const baseIndex = birdseyeCandidatesRef.current.length;
            for (let index = 0; index < imageCount; index++) {
                const result = await imageGeneration.execute({ projectId, operation: "edit", prompt, settings: { model: imageConfig.model, quality: imageConfig.quality, size: imageConfig.size, background: imageConfig.background }, references }, controller.signal);
                assertCurrentWorkflowProject(controller.signal);
                const asset = await appendGeneratedAsset(result.dataUrl, `全屋概念草案-候选-${baseIndex + index + 1}.png`, floorPlan.assetId, prompt, controller.signal);
                assertCurrentWorkflowProject(controller.signal);
                setBirdseyeCandidates((items) => [...items, { assetId: asset.assetId, inputKey: birdKey, prompt, model: imageConfig.model, sourceAssetIds: refs.map((item) => item.assetId) }]);
            }
        } catch (cause) { if (!controller.signal.aborted && isCurrentWorkflowProject()) { setError(cause instanceof Error ? cause.message : "全屋概念草案生成失败"); if (fromAssistant) throw cause; } } finally { if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); } }
    };
    const generateWholeHome = async (fromAssistant = false, count = imageCount) => {
        const currentRooms = roomsRef.current;
        const currentAdoptedRooms = currentRooms.map((room) => ({ room, candidate: adoptedRoom(room) }));
        if (!imageGeneration || !floorPlan || !currentRooms.length || !currentAdoptedRooms.every(({ candidate }) => candidate) || (!fromAssistant && busy) || savingRefinement || controllerRef.current) { if (fromAssistant) throw new Error("请先确认户型，并采用所有房间方案后再生成全屋汇总。"); return; }
        const inputKey = wholeHomeKeyForRooms(currentRooms);
        setBusy(true); setError("");
        const controller = new AbortController(); controllerRef.current = controller;
        const roomResults = currentAdoptedRooms.map(({ room, candidate }) => ({ room, candidate: candidate!, asset: findAsset(candidate!.assetId) })).filter((item): item is { room: Room; candidate: InteriorCandidate; asset: CanvasProjectAsset } => Boolean(item.asset));
        try {
            if (roomResults.length !== currentRooms.length) throw new Error("部分已采用房间效果图已不可用，请重新确认后再生成全屋汇总。");
            const extraRefs = referenceAssetIds.map((id) => findAsset(id)).filter(Boolean) as CanvasProjectAsset[];
            if (extraRefs.length !== referenceAssetIds.length) throw new Error("部分全屋参考图已不存在，请重新选择。");
            const inputAssets = [floorPlan, ...roomResults.map(({ asset }) => asset), ...extraRefs];
            const useRoomOverview = roomResults.length > 1;
            const directAssets = useRoomOverview ? [floorPlan, ...extraRefs] : inputAssets;
            const [dataUrls, roomOverview] = await Promise.all([
                Promise.all(directAssets.map((asset) => readInteriorAssetDataUrl(asset.url, controller.signal))),
                useRoomOverview ? createWholeHomeRoomReference(roomResults.map(({ room, asset }) => ({ name: room.name, url: asset.url })), controller.signal) : undefined,
            ]);
            assertCurrentWorkflowProject(controller.signal);
            const roomPrompt = roomResults.map(({ room, candidate }, index) => `${index + 1}. ${room.name}（${room.type}）：${candidate.designVariant ? `${candidate.designVariant.name}，${candidate.designVariant.style}` : (room.designPrompt ?? room.brief) || "延续全屋风格"}`).join("；");
            const roomReferenceInstruction = roomOverview ? "第2张是已采用效果图总览。按每格标注的序号及房间名对应各区域，保留各房间的家具和材质特点，输出一张完整的轴测剖切鸟瞰图。" : "第2张是已采用的房间效果图。";
            const prompt = `根据户型图和已经确认的各房间室内效果图，生成全屋鸟瞰汇总展示图。第1张是户型图。${roomReferenceInstruction}各房间设计要求：${roomPrompt}。其余图片是设计师选定的全屋参考素材。全屋设计方向：${style}。${floorPlanNote}房间效果图是主要设计结果，请尽量统一材质、色彩、光线和空间关系；含家具布置图时也参考其中家具所在房间及相对布局。输出用于方案展示的全屋鸟瞰图，不作为施工图，不保证精确尺寸、家具坐标或完整 CAD 还原，不要添加参考图中的标题、尺寸文字或蓝色定位标注。`;
            const references = directAssets.map((asset, index) => ({ id: asset.assetId, name: index === 0 ? "户型图（自动判断是否含家具布置）" : !roomOverview && index === 1 ? `${roomResults[0].room.name}已采用效果图` : `全屋参考：${asset.name}`, type: asset.mimeType, dataUrl: dataUrls[index] }));
            if (roomOverview) references.splice(1, 0, { id: "whole-home-room-overview", name: "已采用房间效果图总览", type: "image/jpeg", dataUrl: roomOverview });
            const baseIndex = wholeHomeCandidatesRef.current.length;
            let overviewAssetId: string | undefined;
            for (let index = 0; index < count; index++) {
                setWorkingDetail(`正在生成全屋鸟瞰汇总（${index + 1}/${count}）…`);
                const result = await imageGeneration.execute({ projectId, operation: "edit", prompt, settings: { model: imageConfig.model, quality: imageConfig.quality, size: imageConfig.size, background: imageConfig.background }, references }, controller.signal);
                assertCurrentWorkflowProject(controller.signal);
                if (roomOverview && !overviewAssetId) {
                    const file = await readInteriorResultImage(roomOverview, `全屋鸟瞰汇总-候选-${baseIndex + 1}-房间总览.jpg`, controller.signal);
                    const overview = await importImage(projectId, file, controller.signal);
                    assertCurrentWorkflowProject(controller.signal);
                    if (overview.projectId !== projectId || overview.kind !== "IMAGE") throw new Error("房间效果图总览保存结果无效。");
                    overviewAssetId = overview.assetId;
                    if (!imageAssetsRef.current.some((item) => item.assetId === overviewAssetId)) pendingAssetsRef.current.set(overviewAssetId, overview);
                }
                const asset = await appendGeneratedAsset(result.dataUrl, `全屋鸟瞰汇总-候选-${baseIndex + index + 1}.png`, floorPlan.assetId, prompt, controller.signal);
                assertCurrentWorkflowProject(controller.signal);
                const generationReferences = references.map(({ id, name }, position) => ({ assetId: (position === 1 ? overviewAssetId : undefined) ?? id, label: name }));
                const sourceAssetIds = [...new Set([...inputAssets.map((item) => item.assetId), ...generationReferences.map((item) => item.assetId)])];
                setWholeHomeCandidates((items) => [...items, { assetId: asset.assetId, inputKey, prompt, model: imageConfig.model, sourceAssetIds, generationReferences }]);
            }
        } catch (cause) { if (!controller.signal.aborted && isCurrentWorkflowProject()) { setError(cause instanceof Error ? cause.message : "全屋鸟瞰汇总生成失败"); if (fromAssistant) throw cause; } }
        finally { if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); setWorkingDetail(""); } }
    };
    const ensureRoomLayout = async (room: Room, signal: AbortSignal, replaceFurniturePlan = false,
        includePerspective = room.usePlanOnlyGeneration === false && room.usePerspectiveDraft !== false,
        cadInput?: {
            revision: string;
            assertCurrent: () => Promise<void>;
            crop?: Pick<InteriorRoomLayoutRequest, "imageDataUrl" | "points" | "camera">;
        }) => {
        if (!floorPlan || !isRoomLocationValid(room.location, floorPlanId)) throw new Error("请先在当前户型图上设置房间位置，再识别家具与机位。");
        const preserveFurniturePlan = !replaceFurniturePlan && room.furniturePlan !== undefined;
        const preservedFurniturePlan = preserveFurniturePlan && !roomFurniturePlanValidationError(room.furniturePlan) ? room.furniturePlan : undefined;
        const camera = getRoomCamera(room, floorPlanId);
        const usableCamera = camera && (camera.origin !== "ai" || isRoomCameraAxisAligned(camera)) ? camera : undefined;
        const cachedAnalysis = usableCamera && hasCurrentRoomLayout(room, floorPlanId) ? room.layoutAnalysis : undefined;
        if (!replaceFurniturePlan && cachedAnalysis?.landmarks && room.furniturePlan
            && (!includePerspective || cachedAnalysis.perspectiveVersion === roomPerspectiveVersion)) return room;
        const refreshLandmarks = !replaceFurniturePlan && cachedAnalysis && room.furniturePlan;
        setWorkingDetail(refreshLandmarks && includePerspective ? `正在读取${room.name}的透视底稿结构…`
            : refreshLandmarks ? `正在补充${room.name}的机位说明…` : `正在分析${room.name}的家具布局和拍摄方向…`);
        const imageDataUrl = cadInput?.crop?.imageDataUrl
            ?? await createRoomLocationReference(floorPlan.url, room.location, signal, room.name, [], { preservePlanDetails: true, camera: usableCamera });
        const result: InteriorRoomLayoutResult = await analyzeInteriorRoomLayout({
            imageDataUrl, roomName: room.name, roomType: room.type, points: cadInput?.crop?.points ?? room.location.points,
            camera: cadInput?.crop?.camera ?? (cadInput ? camera : usableCamera), includePerspective,
            ...(cadInput?.crop ? { cadCrop: true } : {}),
            ...(preservedFurniturePlan ? { furniturePlan: preservedFurniturePlan, preserveFurniturePlan: true } : {}),
        }, signal).catch((cause) => {
            signal.throwIfAborted();
            if (!refreshLandmarks || !usableCamera) throw cause;
            return { camera: usableCamera, furniturePlan: refreshLandmarks, space: cachedAnalysis?.space || "", landmarks: cachedAnalysis?.landmarks || {} };
        });
        await cadInput?.assertCurrent();
        assertCurrentWorkflowProject(signal);
        const latest = roomsRef.current.find((item) => item.id === room.id);
        if (workflowStateRef.current.floorPlanId !== floorPlanId || !latest || latest.name !== room.name || latest.type !== room.type || JSON.stringify(latest.location) !== JSON.stringify(room.location)
            || JSON.stringify(latest.camera) !== JSON.stringify(room.camera) || latest.furniturePlanSource !== room.furniturePlanSource || JSON.stringify(latest.furniturePlan) !== JSON.stringify(room.furniturePlan)) {
            throw new Error("房间或户型位置已变化，已丢弃旧的家具分析，请重试。");
        }
        const analysis = {
            furniturePlan: preserveFurniturePlan ? room.furniturePlan : result.furniturePlan,
            furniturePlanSource: preserveFurniturePlan ? room.furniturePlanSource || "ai" as const : "ai" as const,
            layoutAnalysis: {
                ...(refreshLandmarks ? cachedAnalysis : undefined),
                floorPlanId, roomName: room.name, roomType: room.type, points: room.location.points, camera: result.camera,
                ...(cadInput ? { cadRevision: cadInput.revision, camera } : {}),
                space: refreshLandmarks ? cachedAnalysis?.space : result.space,
                landmarks: result.landmarks,
                perspective: includePerspective ? result.perspective : undefined,
                perspectiveVersion: includePerspective ? result.perspectiveVersion : undefined,
            },
        };
        setRooms((items) => items.map((item) => item.id === room.id ? { ...item, ...analysis } : item));
        return { ...latest, ...analysis };
    };
    const identifyRoomPrompt = async (room: Room) => {
        if (busy || controllerRef.current || !roomReady(room)) return;
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        try {
            await ensureRoomLayout(room, controller.signal, true);
            setFurnitureMatchPreview(undefined);
            setRoomGenerationPreview(undefined);
        } catch (cause) {
            if (!controller.signal.aborted && isCurrentWorkflowProject()) setError(cause instanceof Error ? cause.message : "房间布局识别失败，请重试。", "roomLayout");
        }
        finally { if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); setWorkingDetail(""); } }
    };
    const matchRoomFurniture = async (
        room: Room, locationReference: string, selected: InteriorFurnitureReference[],
        pictures: Array<{ asset: CanvasProjectAsset; dataUrl: string }>, requirements: string, useAiMatching: boolean, signal: AbortSignal,
    ): Promise<{ items: RoomFurnitureMatch[]; error?: string; catalogUnavailable?: boolean }> => {
        const pictureById = new Map(pictures.map((picture) => [picture.asset.assetId, picture]));
        const selectedById = new Map(selected.map((item) => [item.assetId, item]));
        const items: RoomFurnitureMatch[] = (room.furniturePlan || []).map(({ reference, ...item }) => {
            if (reference === null) return { ...item, issue: "已设为不使用商品图" };
            if (!reference) return item;
            const name = pictureById.get(reference.assetId)?.asset.name;
            const product = selectedById.get(reference.assetId);
            return name ? { ...item, reference: {
                assetId: reference.assetId, name, source: "manual", catalogId: product?.catalogId,
                appearance: product ? furnitureAppearanceDescription(product) || undefined : undefined,
            } } : item;
        });
        const furniture = items.flatMap((item, slot) => item.category.trim() && !item.reference && !item.issue ? [{
            slot, category: item.category, count: item.count, position: item.relativePosition, orientation: item.orientation, appearance: item.appearance,
        }] : []);
        if (!furniture.length) return { items };
        const categoryBySlot = new Map(furniture.map(({ slot, category }) => [slot, furnitureCategoryKey(category)]));
        const reservedIds = new Set(items.flatMap(({ reference }) => reference ? [reference.assetId] : []));
        const images = pictures.filter(({ asset }) => !reservedIds.has(asset.assetId)).map(({ asset, dataUrl }) => {
            const product = selectedById.get(asset.assetId);
            const tags = assetTags[asset.assetId] || [];
            const description = product
                ? [product.name, product.type, product.variant, product.shape, ...(product.color_tags || []), product.visual_description, roomFurnitureDimensions(product)].filter(Boolean).join(" · ")
                : [asset.name, ...tags].join(" · ");
            const category = product ? furnitureCategory(product) : undefined;
            const tagKeys = [...new Set(tags.map((tag) => furnitureCategoryKey(tag, true)).filter(Boolean))];
            const filenameKey = furnitureCategoryKey(asset.name.replace(/\.[^.]+$/, ""), true);
            const key = product ? productFurnitureCategoryKey(product.type, product.group)
                : tagKeys.length === 1 ? tagKeys[0] : tagKeys.length === 0 ? filenameKey : undefined;
            return { id: asset.assetId, name: product?.name || asset.name, dataUrl, product, description, category, key };
        });
        for (const item of furniture) {
            const key = categoryBySlot.get(item.slot);
            if (!key || furniture.filter(({ slot }) => categoryBySlot.get(slot) === key).length !== 1) continue;
            const candidates = images.filter((image) => image.key === key);
            if (candidates.length !== 1) continue;
            const [{ id, name, product, description }] = candidates;
            if (!canBindFurnitureByCategory(item, requirements, description)) continue;
            items[item.slot].reference = {
                assetId: id,
                name,
                source: "selected",
                catalogId: product?.catalogId,
                appearance: product ? furnitureAppearanceDescription(product) || undefined : undefined,
            };
            reservedIds.add(id);
        }
        const unresolvedFurniture = furniture.filter(({ slot }) => !items[slot].reference);
        if (!useAiMatching) {
            for (const { slot } of unresolvedFurniture) items[slot].issue = "未指定单件商品图，按户型与设计要求生成";
            return { items };
        }
        const matchingImages: FurnitureMatchRequest["images"] = images.flatMap(({ id, dataUrl, description, category, key }) => {
            if (reservedIds.has(id)) return [];
            const slots = unresolvedFurniture.filter(({ slot }) => !key || !categoryBySlot.get(slot) || categoryBySlot.get(slot) === key).map(({ slot }) => slot);
            return slots.length ? [{ dataUrl, products: [{ id, description, category, slots }] }] : [];
        });
        let error: string | undefined;
        if (matchingImages.length) {
            setWorkingDetail("正在核对待匹配的家具参考图…");
            const candidateSlots = new Set(matchingImages.flatMap(({ products }) => products.flatMap(({ slots }) => slots || [])));
            const pending = unresolvedFurniture.filter(({ slot }) => candidateSlots.has(slot));
            const appearanceOnly = pending.every(({ slot }) => {
                const key = categoryBySlot.get(slot);
                return key && furniture.filter((item) => categoryBySlot.get(item.slot) === key).length === 1
                    && images.filter((image) => !reservedIds.has(image.id) && image.key === key).length === 1;
            }) && matchingImages.every(({ products }) => products.every(({ slots }) => slots?.length === 1))
                && matchingImages.length === pending.length;
            try {
                const matches = await requestFurnitureMatches({ requirements, ...(appearanceOnly ? {} : { floorPlan: locationReference }), furniture: pending, images: matchingImages }, signal);
                for (const match of matches) {
                    const picture = match.id && pictureById.get(match.id);
                    if (picture && match.status === "matched") {
                        const product = selectedById.get(picture.asset.assetId);
                        items[match.slot].reference = { assetId: picture.asset.assetId, name: product?.name || picture.asset.name, source: "selected", catalogId: product?.catalogId, appearance: [product ? furnitureAppearanceDescription(product) : "", match.detail].filter(Boolean).join(" · ") || undefined };
                    } else if (match.status === "conflict") {
                        items[match.slot].issue = match.detail ? `参考图冲突：${match.detail}` : "已选图片与清单要求冲突";
                    }
                }
            } catch (cause) {
                signal.throwIfAborted();
                error = cause instanceof Error ? cause.message : "已选参考图匹配失败";
                for (const { slot } of pending) items[slot].issue = error;
            }
        }

        const missing = furniture.filter(({ slot }) => !items[slot].reference && !items[slot].issue);
        if (!missing.length || error) return { items, error };
        setWorkingDetail("正在从家具库查找缺少的参考图…");
        let catalogUnavailable = false;
        try {
            const catalog = await furnitureCatalog.list(signal);
            const selectedCatalogIds = new Set(selected.map(({ catalogId }) => catalogId));
            const availableProducts = catalog.filter(({ id }) => !selectedCatalogIds.has(id));
            const shortlists = new Map<string, { slots: number[]; products: FurnitureCatalogItem[] }>();
            for (const item of missing) {
                const products = searchFurnitureCatalog(availableProducts, {
                    query: item.category, preferences: item.appearance ? [item.appearance] : [],
                }).items;
                if (!products.length) continue;
                const key = JSON.stringify(products.map(({ id }) => id));
                const shortlist = shortlists.get(key);
                if (shortlist) shortlist.slots.push(item.slot);
                else shortlists.set(key, { slots: [item.slot], products });
            }
            const briefs: FurnitureMatchRequest["images"] = [];
            const productsById = new Map<string, FurnitureCatalogItem>();
            for (const { slots, products } of shortlists.values()) {
                const preview = await createFurnitureCatalogPreview(products, furnitureCatalog, signal);
                if (!preview) continue;
                const visible = new Set(preview.catalogIds);
                briefs.push({ dataUrl: preview.dataUrl, products: products.flatMap((product) => {
                    if (!visible.has(product.id)) return [];
                    productsById.set(product.id, product);
                    return [{ id: product.id, slots, category: furnitureCategory(product), description: [product.name, product.type, product.variant, product.shape, product.visualDescription, furnitureDimensions(product)].filter(Boolean).join(" · ") }];
                }) });
            }
            if (briefs.length) {
                const availableSlots = new Set(briefs.flatMap(({ products }) => products.flatMap(({ slots }) => slots || [])));
                const decisions = await requestFurnitureMatches({ requirements, furniture: missing.filter(({ slot }) => availableSlots.has(slot)), images: briefs }, signal);
                for (const decision of decisions) {
                    const product = decision.id && productsById.get(decision.id);
                    if (decision.status === "matched" && product) {
                        try {
                            const { asset } = await importFurnitureItem(product, signal);
                            items[decision.slot].reference = { assetId: asset.assetId, name: product.name, source: "catalog", catalogId: product.id, appearance: [product.variant, product.shape, ...(product.colorTags || []), ...(product.materialTags || []), product.visualDescription, decision.detail].filter(Boolean).join(" · ") || undefined };
                        } catch {
                            signal.throwIfAborted();
                            catalogUnavailable = true;
                            items[decision.slot].issue = "匹配的家具库图片读取失败";
                        }
                    } else {
                        items[decision.slot].issue = decision.detail || "家具库暂无明确匹配";
                    }
                }
            }
        } catch (cause) {
            signal.throwIfAborted();
            catalogUnavailable = true;
            for (const { slot } of missing) {
                if (!items[slot].reference) items[slot].issue ||= cause instanceof Error ? cause.message : "家具库匹配暂不可用";
            }
        }
        for (const { slot } of missing) {
            if (!items[slot].reference) items[slot].issue ||= "缺少匹配的商品图";
        }
        return { items, catalogUnavailable };
    };
    const generateRoom = async (room: Room, fromAssistant = false, assistantPrompt?: string, execution?: { variant?: InteriorAssistantRoomVariant; signal?: AbortSignal; previewOnly?: boolean; expectedPreview?: RoomGenerationPreview }) => {
        const previewOnly = execution?.previewOnly;
        if ((!imageGeneration && !previewOnly) || !floorPlan || (!fromAssistant && busy) || savingRefinement || controllerRef.current) {
            if (fromAssistant) throw new Error("当前没有可用的生图服务、户型图，或工作流正忙。");
            return;
        }
        setBusy(true);
        setError("");
        setWorkingDetail("正在准备用于生图的户型和参考图…");
        if (previewOnly) {
            setRoomGenerationPreview(undefined);
        }
        const controller = new AbortController();
        controllerRef.current = controller;
        const { signal } = controller;
        let furnitureMatchFailed = false;
        const planOnly = !fromAssistant && room.usePlanOnlyGeneration !== false;
        const useAiMatching = !planOnly && (fromAssistant || room.useAiFurnitureMatching === true);
        let analyzingLayout = false;
        let imageStage: "生图" | "保存候选" | undefined;
        let imageRequestId: string | undefined;
        let remoteResultUrl: string | undefined;
        const abort = () => controller.abort();
        execution?.signal?.addEventListener("abort", abort, { once: true });
        try {
            execution?.signal?.throwIfAborted();
            if (!room.name.trim() || !room.type.trim()) throw new Error("请先填写房间名称和类型，再生成效果图。");
            if (!isRoomLocationValid(room.location, floorPlan.assetId)) throw new Error("请先在当前户型图上设置这个房间的位置，再生成效果图。");
            const variant = execution?.variant;
            const expected = execution?.expectedPreview;
            const planRevision = getPlanRevision(room);
            const planEntities = planRevision ? getPlanEntities(room) : [];
            if (room.useFloorPlanLayout && !planEntities.length) throw new Error("当前房间没有可用的 2D 布置。请完善布置，或关闭“使用 2D 平面布置生图”。");
            const usePerspectiveDraft = !planOnly && (Boolean(planRevision) || room.usePerspectiveDraft !== false);
            const planUnit = scaleOf(currentPlanLayout?.calibration) ?? 1;
            const drawing = await loadProjectCadDrawing(projectId);
            assertCurrentWorkflowProject(signal);
            const boundaryKey = (boundaries: Map<string, RoomLocation>) => JSON.stringify([...boundaries].sort(([a], [b]) => a.localeCompare(b)));
            const currentBoundaryKey = boundaryKey(cadRoomBoundaries(drawing, floorPlanId));
            if (drawing?.revision !== projectCadDrawing?.revision) setStoredCad({ projectId, drawing });
            if (boundaryKey(cadBoundariesRef.current) !== currentBoundaryKey) throw new Error("CAD 房间边界已更新，请重新核对生图输入。");
            const cadRevision = roomCadRevision(drawing, room, floorPlanId);
            const cadRoomLinks = cadRevision ? drawing?.roomLinks?.filter(({ roomId }) => roomId === room.id) : undefined;
            const cadProductIds = cadFurnitureProductIds(planOnly ? undefined : cadRoomLinks);
            const cadProducts = new Map(drawing?.furnitureProducts?.filter(({ catalogId }) => cadProductIds.has(catalogId))
                .map((product) => [cadFurnitureReferenceId(product.catalogId), product] as const));
            if (cadProducts.size !== cadProductIds.size) throw new Error("已绑定的 CAD 家具缺少商品图，请在 CAD 工作台重新绑定。");
            if (expected && expected.cadRevision !== cadRevision) throw new Error("项目 CAD 图纸已更新，请重新核对生图输入。");
            const assertCadCurrent = async () => {
                const current = await loadProjectCadDrawing(projectId);
                assertCurrentWorkflowProject(signal);
                if (current?.revision !== drawing?.revision
                    && (roomCadRevision(current, room, floorPlanId) !== cadRevision || boundaryKey(cadRoomBoundaries(current, floorPlanId)) !== currentBoundaryKey)) {
                    setStoredCad({ projectId, drawing: current });
                    throw new Error("项目 CAD 图纸已更新，请重新核对生图输入。");
                }
            };
            let cadNotice: string | undefined;
            if (cadRevision) setWorkingDetail(`正在读取${room.name}的 CAD 图元…`);
            const cadStructure = drawing && cadRoomLinks?.length ? await import("./cad-room-structure")
                .then(async ({ readCadRoomStructure }) => {
                    try {
                        return await readCadRoomStructure(drawing, room.id, room.location!, floorPlan, signal);
                    } catch (cause) {
                        signal.throwIfAborted();
                        cadNotice = cause instanceof Error ? cause.message : "无法读取 CAD 房间结构。";
                        const furnitureLinks = cadRoomLinks?.filter(({ role }) => role === "furniture");
                        if (planOnly && furnitureLinks?.length) {
                            const structureLinks = cadRoomLinks?.filter(({ role }) => role !== "furniture");
                            if (structureLinks?.some(({ role }) => role === "wall")) {
                                try {
                                    return await readCadRoomStructure({ ...drawing, roomLinks: structureLinks }, room.id, room.location!, floorPlan, signal);
                                } catch {
                                    signal.throwIfAborted();
                                }
                            }
                        }
                        if (!furnitureLinks?.length || (!planOnly && !cadProductIds.size)) return undefined;
                        return readCadRoomStructure({ ...drawing, roomLinks: furnitureLinks }, room.id, room.location!, floorPlan, signal).catch((error: unknown) => {
                            signal.throwIfAborted();
                            if (planOnly) return undefined;
                            throw new Error(`无法使用已绑定商品的 CAD 家具，请核对图元和房间范围。${error instanceof Error ? error.message : ""}`);
                        });
                    }
                }) : undefined;
            const knownCamera = getRoomCamera(room, floorPlanId);
            const cadLinework = planOnly && drawing && cadRevision ? await import("./cad-room-linework")
                .then(({ readCadRoomLinework }) => readCadRoomLinework(drawing, room.location!, floorPlan, signal, knownCamera))
                .catch((cause: unknown) => {
                    signal.throwIfAborted();
                    cadNotice = [cadNotice, cause instanceof Error ? cause.message : "无法读取 CAD 局部线稿。"].filter(Boolean).join(" ");
                    return undefined;
                }) : undefined;
            if (planOnly && drawing && !planRevision && !cadRevision) {
                cadNotice = drawing.floorPlanCrop && !drawing.adoptedFromRevision
                    ? "CAD 圈选范围已保存，当前画布还未采用。请先采用 CAD 户型，或将图纸配准到当前底图。"
                    : "当前底图缺少与项目 CAD 图纸的配准关系。";
            }
            const hasCadFurniture = Boolean(cadStructure?.layout.entities.some(({ kind }) => kind === "furniture"));
            const hasCadWalls = Boolean(cadStructure?.layout.entities.some(({ kind }) => kind === "wall"));
            const cadFurnitureOnly = hasCadFurniture && !hasCadWalls;
            let layoutAnalysisTimedOut = expected?.layoutAnalysisTimedOut === true;
            let layoutRecognitionNotice = expected?.layoutRecognitionNotice;
            analyzingLayout = true;
            const hasDesignInputs = hasCadFurniture || room.furniturePlan !== undefined || Boolean(room.designPrompt?.trim());
            const reuseManualLayout = !fromAssistant && (planOnly || Boolean(expected)
                || hasDesignInputs && (!usePerspectiveDraft || (hasCurrentRoomLayout(room, floorPlanId)
                    && room.layoutAnalysis?.perspectiveVersion === roomPerspectiveVersion)));
            let layoutRoom = layoutAnalysisTimedOut || (knownCamera && (planRevision || cadRoomLinks?.length && hasDesignInputs || reuseManualLayout)) ? room
                : await ensureRoomLayout(room, signal, false, !planRevision && !cadRoomLinks?.length && usePerspectiveDraft && !expected?.perspectiveUnavailable).catch((cause: unknown) => {
                assertCurrentWorkflowProject(signal);
                if (!(cause instanceof InteriorRoomLayoutTimeout) || !knownCamera
                    || (knownCamera.origin === "ai" && !isRoomCameraAxisAligned(knownCamera))
                    || (room.furniturePlan && roomFurniturePlanValidationError(room.furniturePlan))) throw cause;
                layoutAnalysisTimedOut = true;
                return room;
            });
            analyzingLayout = false;
            const camera = getRoomCamera(layoutRoom, floorPlanId);
            if (!camera) throw new Error("没有可用的拍摄方向，请在户型图上画箭头后重试。");
            let cadReferenceImage: string | undefined;
            const isStaleCadAnalysis = (analyzedRoom: Room) => analyzedRoom.layoutAnalysis?.cadRevision !== undefined
                && analyzedRoom.layoutAnalysis.cadRevision !== cadRevision;
            const staleFurniture = layoutRoom.furniturePlanSource === "ai" && isStaleCadAnalysis(layoutRoom);
            const missingCadFurniture = cadLinework && !hasCadFurniture && !cadLinework.furniture.length
                && (layoutRoom.furniturePlan === undefined || staleFurniture);
            if (missingCadFurniture && drawing?.floorPlanCrop?.sourceHandles) {
                layoutRecognitionNotice = "本版 CAD 暂无可确认的家具条目，本次按局部线稿处理。可在 CAD 中关联家具图元后再生成。";
            }
            if (!expected && cadLinework && cadRevision && missingCadFurniture && !drawing?.floorPlanCrop?.sourceHandles) {
                const croppedCamera = {
                    ...camera,
                    start: cadLinework.toReferencePoint(camera.start),
                    end: cadLinework.toReferencePoint(camera.end),
                };
                const withinCrop = isRoomCameraValid(croppedCamera);
                const analysisSignal = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
                try {
                    if (withinCrop) cadReferenceImage = cadLinework.createReference(camera);
                    layoutRoom = await ensureRoomLayout(layoutRoom, analysisSignal, true, false, {
                        crop: cadReferenceImage ? {
                            imageDataUrl: cadReferenceImage,
                            points: room.location.points.map(cadLinework.toReferencePoint),
                            camera: croppedCamera,
                        } : undefined,
                        revision: cadRevision,
                        assertCurrent: assertCadCurrent,
                    });
                } catch {
                    signal.throwIfAborted();
                    await assertCadCurrent();
                    layoutRecognitionNotice = analysisSignal.aborted
                        ? "家具识别超过 30 秒，本次按平面参考图生成。"
                        : "家具识别未完成，本次按平面参考图生成。";
                }
            }
            const furniturePlan = layoutRoom.furniturePlanSource === "ai" && isStaleCadAnalysis(layoutRoom) ? undefined : layoutRoom.furniturePlan;
            const hasStructuredFurniture = Boolean(planRevision || hasCadFurniture || cadLinework?.furniture.length);
            const flatFurniture = planOnly && !hasStructuredFurniture ? furniturePlan : undefined;
            const flatFurnitureText = roomFurniturePlanText(flatFurniture);
            const flatSpace = planOnly && !cadLinework && !hasCadWalls && !planRevision && hasCurrentRoomLayout(layoutRoom, floorPlanId)
                && !isStaleCadAnalysis(layoutRoom) ? layoutRoom.layoutAnalysis?.space : undefined;
            const landmarks = layoutAnalysisTimedOut || planRevision || cadStructure ? undefined : layoutRoom.layoutAnalysis?.landmarks;
            const inputKey = roomKey(layoutRoom, referenceAssetIds, currentPlanLayout, cadRevision ?? null);
            const annotations = getFloorPlanAnnotations(roomsRef.current, floorPlanId).filter(({ id }) => id !== room.id);
            const annotationKey = JSON.stringify(annotations);
            const assertRoomCurrent = () => {
                assertCurrentWorkflowProject(signal);
                const latest = roomsRef.current.find((item) => item.id === room.id);
                const current = workflowStateRef.current;
                const latestLayout = current.floorPlanLayouts?.find((layout) => layout.floorPlanId === current.floorPlanId);
                if (!latest || current.floorPlanId !== floorPlanId || current.style !== style
                    || Boolean(latest.useFloorPlanLayout) !== Boolean(room.useFloorPlanLayout)
                    || (!fromAssistant && (latest.usePlanOnlyGeneration !== false) !== planOnly)
                    || (!planOnly && !fromAssistant && Boolean(latest.useAiFurnitureMatching) !== useAiMatching)
                    || (!planOnly && !planRevision && (latest.usePerspectiveDraft !== false) !== usePerspectiveDraft)
                    || roomKey(latest, current.referenceAssetIds ?? [], latestLayout, cadRevision ?? null) !== inputKey
                    || JSON.stringify(getFloorPlanAnnotations(roomsRef.current, floorPlanId).filter(({ id }) => id !== room.id)) !== annotationKey) {
                    throw new Error("房间设计条件已变化，已停止后续生成，请重新发起。");
                }
            };
            const selectedFurniture: InteriorFurnitureReference[] = [];
            for (const catalogId of variant?.catalogIds || []) {
                const item = furnitureSearchResultsForRequestRef.current.get(room.id)?.get(catalogId);
                if (!item) throw new Error(`方案“${variant!.name}”引用了尚未为本房间检索到的家具 ${catalogId}，未开始生图。`);
            }
            for (const catalogId of variant?.catalogIds || []) {
                const { reference } = await importFurnitureItem(furnitureSearchResultsForRequestRef.current.get(room.id)!.get(catalogId)!, controller.signal);
                selectedFurniture.push(reference);
            }
            const lockedIds = new Set(layoutRoom.furniturePlan?.flatMap(({ reference }) => reference ? [reference.assetId] : []));
            const projectFurniture = projectFurnitureReferences(roomsRef.current);
            const roomReferenceIds = variant ? room.referenceAssetIds.filter((id) => lockedIds.has(id) || !room.furnitureReferences?.some((item) => item.assetId === id)) : room.referenceAssetIds;
            const selectedIds = planOnly ? [] : [...new Set([...roomReferenceIds, ...selectedFurniture.map((item) => item.assetId)])].filter((id) => id !== floorPlan.assetId);
            const count = fromAssistant ? 1 : imageCount;
            if (expected && (expected.annotationKey !== annotationKey || expected.count !== count || expected.planOnly !== planOnly
                || expected.usePerspectiveDraft !== usePerspectiveDraft || expected.planRevision !== planRevision)) {
                throw new Error("户型标注或生图设置已变化，请重新核对生图输入。");
            }
            const reviewedDataById = expected ? new Map(expected.references.map(({ id, url }) => [id, url])) : undefined;
            const locationReferenceId = `room-location-${room.id}`;
            const floorPlanReferenceId = `room-floor-plan-${room.id}`;
            const perspectiveReferenceId = `room-perspective-${room.id}`;
            const layoutReferenceId = `room-layout-${room.id}`;
            const perspective = !layoutAnalysisTimedOut && layoutRoom.layoutAnalysis?.perspectiveVersion === roomPerspectiveVersion ? layoutRoom.layoutAnalysis.perspective : undefined;
            const readProjectPicture = async (id: string) => {
                const asset = findAsset(id);
                if (!asset) throw new Error("部分设计参考图已不存在，请重新选择后生成。");
                const reviewed = reviewedDataById?.get(id);
                if (reviewed) return { asset, dataUrl: reviewed };
                try {
                    const dataUrl = asset.url.startsWith("blob:")
                        ? await readInteriorBlobDataUrl(await readAssetContent(projectId, id, signal), signal)
                        : await readInteriorAssetDataUrl(asset.url, signal);
                    return { asset, dataUrl };
                } catch (cause) {
                    signal.throwIfAborted();
                    // Imported legacy assets can still have a live URL without a stored Blob.
                    if (asset.url.startsWith("blob:")) {
                        try { return { asset, dataUrl: await readInteriorAssetDataUrl(asset.url, signal) }; }
                        catch { signal.throwIfAborted(); }
                    }
                    throw new Error(`无法读取参考图「${asset.name}」，请在项目素材中检查这张图片。`, { cause });
                }
            };
            const readPicture = async (id: string) => {
                const product = cadProducts.get(id);
                if (!product) return readProjectPicture(id);
                const mimeType = cadFurnitureProductMime(product.imageDataUrl);
                if (!mimeType) throw new Error(`家具商品 ${product.catalogId} 的图片无效，请重新绑定。`);
                const ext = mimeType === "image/jpeg" ? "jpg" : mimeType.slice("image/".length);
                return { asset: { assetId: id, name: `${product.catalogId}-${product.name}.${ext}`, mimeType }, dataUrl: product.imageDataUrl };
            };
            let frameVisibility = expected?.frameVisibility;
            const rememberFrame = (visibility: RoomFrameVisibility) => { frameVisibility = visibility; };
            const drawPerspective = async () => {
                if (expected) return reviewedDataById?.get(perspectiveReferenceId);
                if (!usePerspectiveDraft) return;
                if (planRevision) {
                    const { createFloorPlanPerspectiveDraft } = await import("./floor-plan-editor/perspective");
                    return createFloorPlanPerspectiveDraft(planEntities, planUnit, room.location!, camera, floorPlan, perspectiveFrame, signal, rememberFrame);
                }
                if (cadStructure && hasCadWalls) {
                    const { createFloorPlanPerspectiveDraft } = await import("./floor-plan-editor/perspective");
                    return createFloorPlanPerspectiveDraft(cadStructure.layout.entities, cadStructure.unit, room.location!, camera, floorPlan, perspectiveFrame, signal, rememberFrame);
                }
                if (cadRoomLinks?.length) return;
                if (perspective) return createRoomPerspectiveDraft(floorPlan.url, room.location!, camera, perspective, perspectiveFrame, signal);
            };
            const layoutForReference = planRevision && currentPlanLayout ? { ...currentPlanLayout, entities: planEntities } : cadStructure?.layout;
            const perspectiveTask = drawPerspective().catch(() => { signal.throwIfAborted(); return undefined; });
            const [locationReference, floorPlanReference, pictures, perspectiveReference, layoutReference] = await Promise.all([
                reviewedDataById?.get(locationReferenceId) ?? cadReferenceImage ?? cadLinework?.createReference(camera)
                    ?? createRoomLocationReference(floorPlan.url, room.location, signal, room.name, [], {
                    preservePlanDetails: true, camera, frame: perspectiveFrame, cameraDetail: { roomName: room.name, front: landmarks?.front },
                }),
                perspectiveTask.then((draft) => planOnly || draft && frameVisibility ? undefined
                    : reviewedDataById?.get(floorPlanReferenceId) ?? createRoomLocationReference(floorPlan.url, room.location!, signal, room.name, annotations, {
                        preservePlanDetails: true, fullPlan: true, camera, frame: perspectiveFrame, cameraDetail: { roomName: room.name, front: landmarks?.front },
                    })),
                Promise.all(selectedIds.map(readProjectPicture)),
                perspectiveTask,
                layoutForReference?.entities.length ? reviewedDataById?.get(layoutReferenceId)
                    ?? import("./floor-plan-editor/png").then(({ roomPlanReference }) =>
                        roomPlanReference(layoutForReference, floorPlan.url, { name: room.name, location: room.location!, camera, frame: perspectiveFrame }, signal, planOnly))
                    : undefined,
            ]);
            assertRoomCurrent();
            const roomPrompt = layoutRoom.designPrompt ?? (planOnly || planRevision ? layoutRoom.brief
                : roomDesignPromptDraft(cadStructure ? { ...layoutRoom, layoutAnalysis: undefined,
                    ...(hasCadFurniture ? { furniturePlan: undefined } : {}) } : layoutRoom));
            const designDirection = variant
                ? `方案：${variant.name}。风格：${variant.style}。搭配：${variant.prompt}。`
                : style.trim() ? `全屋风格：${style}。` : "";
            const requirements = [designDirection, roomPrompt.trim(), assistantPrompt?.trim()].filter(Boolean).join("\n\n");
            for (const product of selectedFurniture) projectFurniture.set(product.assetId, product);
            const productReferences = selectedIds.flatMap((id) => {
                const product = projectFurniture.get(id);
                return product ? [product] : [];
            });
            const matchKey = roomFurnitureMatchKey(inputKey, selectedIds, assetTags, projectFurniture, useAiMatching);
            if (expected && expected.key !== matchKey) {
                throw new Error("房间条件或参考图已变化，请重新核对生图输入。");
            }
            const existingMatch = furnitureMatchPreview?.key === matchKey && furnitureMatchPreview.requirements === requirements
                && !furnitureMatchPreview.error && (!furnitureMatchPreview.catalogUnavailable || expected)
                && furnitureMatchPreview.items.every((item) => !item.reference || findAsset(item.reference.assetId))
                ? furnitureMatchPreview : undefined;
            const furnitureEntities = cadStructure?.layout.entities ?? planEntities;
            const furnitureUnit = cadStructure?.unit ?? cadLinework?.unit ?? planUnit;
            const measuredFrame = perspectiveReference && layoutReference ? frameVisibility : undefined;
            const planLabels = planFurnitureLabels(furnitureEntities);
            const hiddenFurniture = new Set(furnitureEntities.flatMap((entity) =>
                measuredFrame && entity.kind === "furniture" && !measuredFrame.has(entity.id) ? [planLabels.get(entity.id)!] : []));
            const layoutFurniture: RoomFurnitureMatch[] = furnitureEntities.flatMap((entity) => {
                if (entity.kind !== "furniture") return [];
                const direction = entity.angle * Math.PI / 180;
                const horizontal = Math.sin(-direction), vertical = Math.cos(direction);
                const bearing = Math.abs(horizontal) > Math.abs(vertical) ? horizontal < 0 ? "左" : "右" : vertical < 0 ? "上" : "下";
                const product = planOnly ? undefined : entity.product;
                const category = planLabels.get(entity.id) ?? entity.name;
                const cadProduct = product && cadProducts.get(product.assetId);
                const asset = product && !cadProduct ? findAsset(product.assetId) : undefined;
                if (product && !cadProduct && !asset) throw new Error(`平面家具「${category}」的商品参考图已丢失，请重新绑定。`);
                const seatView = planSeatView(entity, camera, floorPlan.width, floorPlan.height);
                return [{ category, count: 1,
                    relativePosition: `${planPositionMm(entity.center, furnitureUnit)}，${planViewPosition(entity.center, camera, floorPlan.width, floorPlan.height)}`,
                    orientation: entity.frontUnknown ? "正面未指定，按家具线稿与标注户型辨认"
                        : `正面按符号箭头，主要朝图纸${bearing}，顺时针旋转 ${Math.round(entity.angle * 10) / 10}°（0° 朝图纸下方）${seatView ? `，${seatView}` : ""}`,
                    appearance: `${Math.round(entity.widthMm)} × ${Math.round(entity.depthMm)} mm`,
                    ...(planOnly ? { issue: "按平面图中的家具类型与占地生成" } : {}),
                    ...(product && (cadProduct || asset) ? { reference: {
                        assetId: product.assetId, name: cadProduct ? `${cadProduct.name} · ${cadProduct.catalogId}` : asset!.name,
                        source: "manual" as const, catalogId: product.catalogId, appearance: cadProduct?.variant,
                    } } : {}),
                }];
            });
            const directFurniture: RoomFurnitureMatch[] = cadLinework ? cadLinework.furniture.map(({ label, category, center, width, depth }) => ({
                category: `${label} ${category}`,
                count: 1,
                relativePosition: `中心 ${planPositionMm(center, cadLinework.coordinateScale)}，${planViewPosition(center, camera, floorPlan.width, floorPlan.height)}`,
                appearance: `图纸横纵占地约 ${Math.round(width)} × ${Math.round(depth)} ${cadLinework.coordinateUnit}`,
                issue: "从 CAD 图元读取",
            })) : [];
            const usePlanFurniture = Boolean(planRevision) || hasCadFurniture;
            const reviewedMatch = expected && { items: expected.furnitureMatches, error: expected.matchingWarning };
            const match = usePlanFurniture || planOnly ? { items: flatFurniture?.map((item) => ({
                ...item, reference: undefined, issue: layoutRoom.furniturePlanSource === "manual" ? "采用已保存的家具布局" : "按图面识别",
            })) ?? [...layoutFurniture, ...directFurniture], error: undefined }
                : reviewedMatch ?? existingMatch ?? await matchRoomFurniture(layoutRoom, locationReference, productReferences, pictures, requirements, useAiMatching, signal);
            const furnitureMatches = match.items;
            assertRoomCurrent();
            if (!planOnly && !usePlanFurniture && !reviewedMatch && !existingMatch && !variant) setFurnitureMatchPreview({ key: matchKey, requirements, ...match });
            if (match.error && fromAssistant) {
                furnitureMatchFailed = true;
                throw new Error(match.error);
            }

            const fixedFurniture = furnitureMatches.filter((item) => item.category.trim());
            const matchingWarning = match.error || (!fromAssistant && "catalogUnavailable" in match && match.catalogUnavailable
                ? "家具库补图未完成，已保留可用的匹配结果。" : undefined);
            const useSelectedPictures = !fromAssistant && (!useAiMatching || Boolean(matchingWarning));
            const shownFurniture = fixedFurniture.filter((item) => !hiddenFurniture.has(item.category));
            const visibleAssets = new Set(shownFurniture.flatMap(({ reference }) => reference ? [reference.assetId] : []));
            const visibleProducts = new Set(shownFurniture.flatMap(({ reference }) => reference?.catalogId ? [reference.catalogId] : []));
            const hiddenAssets = new Set<string>();
            const hiddenProducts = new Set<string>();
            for (const { category, reference } of fixedFurniture) {
                if (!reference || !hiddenFurniture.has(category)) continue;
                if (!visibleAssets.has(reference.assetId)) hiddenAssets.add(reference.assetId);
                if (reference.catalogId && !visibleProducts.has(reference.catalogId)) hiddenProducts.add(reference.catalogId);
            }
            const isHiddenProduct = (id: string) => hiddenAssets.has(id) || hiddenProducts.has(projectFurniture.get(id)?.catalogId ?? "");
            const evidenceFurniture = fixedFurniture.map((item) => hiddenFurniture.has(item.category)
                ? { ...item, reference: undefined, issue: "本机位底稿中未露出" } : item);
            const furnitureIds = new Set([
                ...shownFurniture.flatMap((item) => item.reference ? [item.reference.assetId] : []),
                ...(useSelectedPictures || usePlanFurniture || !fixedFurniture.length ? selectedIds : selectedFurniture.map((item) => item.assetId))
                    .filter((id) => !isHiddenProduct(id) && !cadProductIds.has(projectFurniture.get(id)?.catalogId ?? "")),
            ]);
            const fullHomeIds = planOnly ? [] : referenceAssetIds.filter((id) => !isHiddenProduct(id) && id !== floorPlan.assetId && (!selectedIds.includes(id) || furnitureIds.has(id))
                && !cadProductIds.has(projectFurniture.get(id)?.catalogId ?? ""));
            const referenceIds = [...new Set([...furnitureIds, ...fullHomeIds])];
            const selectedPictures = new Map(pictures.map((picture) => [picture.asset.assetId, picture]));
            const reference = await Promise.all(referenceIds.map((id) => selectedPictures.get(id) ?? readPicture(id)));
            assertRoomCurrent();
            const structuralReferences = [
                ...(perspectiveReference ? [{ id: perspectiveReferenceId, name: cadStructure ? "CAD 结构透视底稿" : planRevision ? "2D 布置透视底稿" : "透视底稿", dataUrl: perspectiveReference }] : []),
                ...(layoutReference ? [{ id: layoutReferenceId, name: hasCadFurniture ? "CAD 房间与家具布置" : cadStructure ? "CAD 房间墙体与门窗" : "编辑后的 2D 平面布置", dataUrl: layoutReference }] : []),
                ...(floorPlanReference ? [{ id: floorPlanReferenceId, name: "完整标注户型", dataUrl: floorPlanReference }] : []),
                ...(!measuredFrame ? [{ id: locationReferenceId, name: cadLinework ? "CAD 实测线稿与机位" : "局部户型与机位", dataUrl: locationReference }] : []),
            ];
            const references = [
                ...structuralReferences.map(({ id, name, dataUrl }) => ({ id, name: `${room.name} · ${name}`, type: "image/png", dataUrl })),
                ...reference.map(({ asset, dataUrl }) => {
                    const categories = [...new Set(shownFurniture.flatMap((item) => item.reference?.assetId === asset.assetId ? [item.category] : []))];
                    const role = categories.length ? `${categories.join("、")}的商品外观`
                        : furnitureIds.has(asset.assetId) ? "房间外观参考，未绑定单件家具" : "风格参考，仅用于色彩、材质和光线";
                    return { id: asset.assetId, name: `${role} · ${asset.name}`, type: asset.mimeType, dataUrl };
                }),
            ];
            const referenceNumbers = new Map<string, number>(references.map(({ id }, index) => [id, index + 1]));
            const perspectiveNumber = referenceNumbers.get(perspectiveReferenceId);
            const layoutNumber = referenceNumbers.get(layoutReferenceId);
            const locationNumber = referenceNumbers.get(locationReferenceId) ?? layoutNumber;
            const planNumber = referenceNumbers.get(floorPlanReferenceId) ?? locationNumber;
            const task = `生成一张${room.name}（${room.type}）的室内效果图。`;
            const planFurniturePrompt = layoutFurniture.length ? [
                "平面家具清单（每个编号一件，中心坐标以整个户型底图左上角为原点，X 向右、Y 向下，单位 mm）：",
                ...layoutFurniture.map(({ category, relativePosition, orientation, appearance }) => `- ${category}：中心 ${relativePosition}，占地 ${appearance}，${orientation}。`),
            ].join("\n") : "";
            const directFurniturePrompt = cadLinework && directFurniture.length ? [
                `局部 CAD 线稿上的 C 编号对应以下原图对象。坐标原点为户型底图左上，X 向右、Y 向下，单位为 ${cadLinework.coordinateUnit}。按每条记录保留独立对象。相叠的圆形轮廓保留各自的中心、尺寸和相叠关系。类别未标注的对象按原图轮廓处理。`,
                ...directFurniture.map(({ category, relativePosition, appearance }) => `- ${category}，${relativePosition}，${appearance}。`),
            ].join("\n") : "";
            let planGeometryPrompt = "";
            let flatGeometryPrompt = "";
            if (layoutForReference || cadLinework?.unit !== undefined) {
                const unit = furnitureUnit;
                const { width, height } = floorPlan;
                const bounds = roomLocationBounds(room.location);
                const { start, end } = roomCameraGeometry(camera, width, height);
                const outline = room.location.points.map(({ x, y }) => planPositionMm({ x: x * width, y: y * height }, unit));
                const outlineSource = room.location.approximate ? "依据 CAD 墙线推算的房间选区"
                    : room.location.origin === "cad" ? "图纸房间轮廓" : "户型上的房间选区";
                const structure = planStructurePrompt(furnitureEntities, unit, { camera, width, height });
                const horizontalMm = Math.round((bounds.right - bounds.left) * width * unit);
                const verticalMm = Math.round((bounds.bottom - bounds.top) * height * unit);
                const cameraPosition = `固定眼平机位，从红点 ${planPositionMm(start, unit)} 沿箭头指向 ${planPositionMm(end, unit)}，坐标以户型底图左上角为原点，X 向右、Y 向下，单位 mm。`;
                planGeometryPrompt = [
                    `${outlineSource}横向跨度 ${horizontalMm} mm，纵向跨度 ${verticalMm} mm。轮廓顶点按顺序闭合，单位 mm：${outline.join(" → ")}。墙体和开口以图纸上的独立图元为准。`,
                    cameraPosition,
                    structure,
                ].filter(Boolean).join("\n");
                flatGeometryPrompt = [`${outlineSource}的横纵跨度为 ${horizontalMm} × ${verticalMm} mm。`, cameraPosition,
                    room.location.origin === "cad" && outline.length <= 16 ? `房间范围顶点沿轮廓排列，坐标系与机位相同。${outline.join(" → ")}。` : "",
                    structure,
                ].filter(Boolean).join("\n");
            }
            const geometrySource = planRevision ? "平面数据来自校准后的 2D 布置。"
                : cadFurnitureOnly ? "家具占地来自 CAD，墙体与开口按户型图片辨认。"
                : hasCadWalls ? "墙体和已解析门窗来自本房间关联的 CAD 图元。"
                : cadLinework ? "局部线稿直接取自配准后的 DXF，墙体、门窗和家具可结合原图符号辨认。"
                : cadStructure ? "房间范围按 CAD 标定尺度读取，墙体、门窗和家具请结合局部户型图辨认。"
                : "本次使用标注户型图，CAD 毫米数据未读取。";
            const entityCounts = layoutForReference ? ["wall", "door", "window", "open", "furniture"].map((kind) =>
                furnitureEntities.filter((entity) => entity.kind === kind).length) : undefined;
            const planVariant = cadRevision ? activeProjectCadPlanVariant(drawing) : undefined;
            const geometryEvidence = [planVariant ? "CAD 户型版次 · " + planVariant.name : "", geometrySource,
                entityCounts ? `已读取 ${entityCounts[0]} 段墙、${entityCounts[1]} 个门、${entityCounts[2]} 个窗、${entityCounts[3]} 个开放口、${entityCounts[4]} 件家具。` : "",
                perspectiveReference && imageConfig.size === "auto" ? "自动尺寸按当前方形底稿请求 1024 × 1024。" : "", planGeometryPrompt, planFurniturePrompt, directFurniturePrompt, cadLinework?.evidence,
                matchingWarning ? `家具匹配未完成，沿用已有参考图。${matchingWarning}` : "",
                perspectiveReference && !layoutReference ? "透视底稿按视觉识别结果估算。" : "",
                perspectiveReference && layoutReference ? measuredFrame ? "入画范围按本次底稿测量，竖向尺寸采用示意值。" : "本次使用透视底稿与平面图，家具可见范围未测得。" : "",
            ].filter(Boolean).join("\n\n");
            const cadFurnitureRule = hasCadFurniture
                ? "保留 CAD 平面中各编号家具的数量、位置和朝向。忽略未关联的家具符号。"
                : "";
            const roomReferenceSet = new Set(roomReferenceIds);
            const decorationReferences = references.slice(structuralReferences.length).flatMap(({ id }) =>
                roomReferenceSet.has(id) ? [`第${referenceNumbers.get(id)}张`] : []);
            const decorationPrompt = [
                "装饰限制适用于整张图。保持桌面、台面和柜顶整洁，墙面留白。禁止自行添加挂画、花瓶、花艺、盆栽、书、杯子、毛巾或其他摆件。忽略商品图和风格图中的陈列道具。",
                decorationReferences.length ? `仅当设计要求明确点名某件装饰，并将 ${decorationReferences.join("、")} 中的对应房间参考图指定为该件装饰的外观时，才可加入该件。` : "本次没有可用的房间装饰参考图，以上装饰全部省略。",
            ].join("\n");
            const finishing = "输出自然的室内摄影效果，画面里去除说明文字、框线与箭头。";
            const withoutProduct = useSelectedPictures && !usePlanFurniture ? layoutRoom.furniturePlan?.filter((item) => item.reference === null && item.category.trim())
                .map((item) => [item.category, item.relativePosition].filter(Boolean).join(" · ")) : undefined;
            const prompt = planOnly ? [
                task,
                layoutNumber && cadFurnitureOnly
                    ? `第${layoutNumber}张给出已关联的 CAD 家具线条和 F 编号。按第${locationNumber}张${cadLinework ? "CAD 局部线稿" : "原户型局部"}确定墙体、门窗和开放口。两张图中同一位置的同一家具只摆放一次。`
                    : layoutNumber ? `第${layoutNumber}张是房间平面主图。实线墙体、门窗、开放口和编号家具以这张图及下方数据为准。第${locationNumber}张${cadLinework ? "CAD 局部线稿" : "原户型局部"}用于核对周围空间及平面主图未标出的构件。`
                        : `第${locationNumber}张是${cadLinework ? "从 DXF 绘制的局部 CAD 线稿" : "原户型局部"}。蓝线圈出本次房间，按图上能辨认的墙、门窗、开放口和家具布置生成。`,
                `从第${layoutNumber ?? locationNumber}张的红点沿红箭头水平拍摄，保持眼平室内视角和所选站位。画面的左右以人在红点面向箭头时为准，家具允许遮挡或出画。图中其他视线符号和尺寸线仅为制图标注。`,
                "保留图纸上可辨认的开放交界和通道。蓝色轮廓线只标出房间范围。用有明确墙体图元的线段确定墙面，边界上的空白或未确定的结构维持平面图中的空间关系。",
                flatGeometryPrompt,
                cadLinework?.dividerHint,
                !hasCadWalls && !drawing?.floorPlanCrop?.sourceHandles ? cadLinework?.structureHint : "",
                flatSpace ? `图面可辨认的空间关系。房间方位按平面图描述。\n${flatSpace}` : "",
                planFurniturePrompt,
                directFurniturePrompt,
                flatFurnitureText ? `按平面图保留下列家具及其数量、位置和相对关系。\n${flatFurnitureText}` : "",
                "按图保留大件家具的种类、数量与位置。保持通道畅通。",
                requirements ? `将下方装修要求应用于上述布局。已提供的结构、机位和家具布置优先。\n${requirements}` : "",
                finishing,
            ].filter(Boolean).join("\n") : (measuredFrame && perspectiveNumber && layoutNumber ? [
                task,
                `保持第${perspectiveNumber}张的眼平机位、画幅、墙角和遮挡关系。沿底稿的画边渲染可见家具，保持镜头距离。`,
                `按第${layoutNumber}张局部平面的房间轮廓、门窗及家具编号核对布置。红点是站位，扇形是水平取景范围。`,
                describeRoomFrame(furnitureEntities, furnitureUnit, camera, floorPlan, measuredFrame),
                hiddenFurniture.size ? `本机位底稿中未露出${[...hiddenFurniture].join("、")}，维持当前遮挡或出画状态。` : "",
                furnitureEntities.some((entity) => entity.kind === "window" && measuredFrame.has(entity.id)) ? "保留可见窗洞和窗框，玻璃保持透光。" : "",
                "画外或遮住的家具维持原位。",
                requirements,
                matchedFurniturePrompt(shownFurniture, referenceNumbers, usePlanFurniture, { concise: true }),
                ...references.slice(structuralReferences.length).flatMap(({ id, name }) => shownFurniture.some(({ reference }) => reference?.assetId === id)
                    ? [] : [`第${referenceNumbers.get(id)}张图：${name}。`]),
            ] : [
                task,
                perspectiveNumber ? `第${perspectiveNumber}张透视底稿是构图主图。保持水平眼平视角、正前方开口、家具朝向和遮挡关系，保持画面左右两侧的布置和当前取景。${layoutNumber ? `以第${layoutNumber}张核对家具类型、尺寸与数量，允许家具被遮挡或出画。底稿中的家具形体和竖向高度为示意。` : "墙高和物体尺寸取合理视觉比例，底稿省略的家具按标注户型和布局要求处理。"}将示意色块渲染成真实材质及对应商品。` : "",
                layoutNumber ? cadStructure
                    ? `第${layoutNumber}张是已关联图元绘制的 CAD 房间平面。${cadFurnitureOnly ? `CAD 图元提供已编号家具的占地、位置和正面。请以第${planNumber}张和第${locationNumber}张标注户型核对墙体、门窗和开口。` : "已标出的墙体和门窗以它为准，保留开口。"}红色箭头是相机方向，家具符号内的箭头是已指定的正面。`
                    : `第${layoutNumber}张是设计师编辑的房间平面图。已绘制的实线墙体、门窗、虚线开放口以及家具占地与朝向优先于原始户型及识别文字。F 编号标识单件家具，符号内的箭头指向家具正面，红色箭头是相机拍摄方向。按清单保留已摆放家具的种类和数量。` : "",
                `第${planNumber}张是完整标注户型，蓝色轮廓标出目标房间。第${locationNumber}张是同一户型的局部放大。以红点和箭头锁定相机。${hasCadFurniture || layoutNumber && !cadStructure ? "这两张图用来核对房间边界和补充未绘制的墙体、门窗及相邻空间。" : "保留图上可辨认的家具类型、数量、位置和朝向。仅按设计师明确提出的家具改动调整，识别文字与图纸冲突时按图纸。图上没有家具布置的区域可按设计要求布置。"}商品图只参考外观、颜色和材质，忽略商品图的构图、摆放和背景。`,
                cadRevision
                    ? `机位以第${layoutNumber ?? planNumber}张图的红点和箭头为准。从红点沿箭头水平取景，以这个站位判定画面左右。允许家具被遮挡或出画，保持机位和朝向。`
                    : roomCameraPrompt(camera, landmarks, layoutNumber ?? planNumber),
                selectedCadReference ? "DXF 线稿中缺失的图元保持未知。" : "",
                requirements,
                planGeometryPrompt,
                planFurniturePrompt,
                matchedFurniturePrompt(fixedFurniture, referenceNumbers, usePlanFurniture),
                ...references.slice(1).map(({ id, name }) => `第${referenceNumbers.get(id)}张图：${name}`),
                ...(!fixedFurniture.length ? productReferences.map((item) => [item.name, item.type, furnitureAppearanceDescription(item)].filter(Boolean).join(" · ")) : []),
            ]).concat(cadFurnitureRule, withoutProduct?.length ? `以下家具按布局与设计文字处理，不套用商品参考图：${withoutProduct.join("；")}。` : "", decorationPrompt, finishing).filter(Boolean).join("\n");
            await assertCadCurrent();
            assertRoomCurrent();
            const settings = { model: imageConfig.model, quality: imageConfig.quality,
                size: perspectiveReference && imageConfig.size === "auto" ? "1024x1024" : imageConfig.size, background: imageConfig.background };
            if (previewOnly) {
                const currentRoom = roomsRef.current.find(({ id }) => id === activeRoomIdRef.current) || roomsRef.current[0];
                if (stageRef.current !== 4 || currentRoom?.id !== room.id) return;
                const chosenAssets = planOnly ? [...new Set(roomReferenceIds)].flatMap((id) => {
                    const asset = findAsset(id);
                    return asset && id !== floorPlanId ? [asset] : [];
                }) : pictures.map(({ asset }) => asset);
                const unmatched = chosenAssets.flatMap((asset) => {
                    if (referenceNumbers.has(asset.assetId)) return [];
                    const product = projectFurniture.get(asset.assetId);
                    return [{
                        id: asset.assetId,
                        label: product ? `${furnitureCategory(product)} · ${product.name}（${product.catalogId}）` : asset.name,
                        url: asset.url,
                    }];
                });
                setRoomGenerationPreview({
                    roomId: room.id, key: matchKey, annotationKey, count, planOnly, settings, prompt, unmatchedReferences: unmatched, furnitureMatches: evidenceFurniture,
                    usePerspectiveDraft, planRevision, cadRevision, cadNotice, cadFurnitureOnly, perspectiveUnavailable: usePerspectiveDraft && !perspectiveReference, structuralReferenceCount: structuralReferences.length,
                    ...(layoutAnalysisTimedOut ? { layoutAnalysisTimedOut: true } : {}),
                    geometryEvidence, matchingWarning, layoutRecognitionNotice, configuredSize: imageConfig.size, frameVisibility: measuredFrame,
                    references: references.map(({ id, name, dataUrl }) => ({ id, label: name, url: dataUrl })),
                });
                return;
            }
            if (!imageGeneration) return;
            if (expected && (expected.prompt !== prompt || JSON.stringify(expected.settings) !== JSON.stringify(settings)
                || expected.references.length !== references.length || references.some(({ id, name, dataUrl }, index) => {
                    const reference = expected.references[index];
                    return reference.id !== id || reference.label !== name || reference.url !== dataUrl;
                }))) {
                throw new Error("生图输入在核对后发生了变化，请重新打开“核对生图输入”。");
            }
            const savedReferenceIds = new Map<string, string>();
            const structuralIds = new Set(structuralReferences.map(({ id }) => id));
            const baseIndex = layoutRoom.candidates?.length || 0;
            for (let index = 0; index < count; index++) {
                imageStage = undefined;
                imageRequestId = undefined;
                remoteResultUrl = undefined;
                await assertCadCurrent();
                assertRoomCurrent();
                const layoutNote = layoutAnalysisTimedOut ? " · 沿用已有机位" : "";
                const perspectiveNote = usePerspectiveDraft && !perspectiveReference
                    ? cadStructure ? " · 使用 CAD 房间平面" : planRevision ? " · 使用 2D 平面布置" : " · 本次沿用标注户型" : "";
                imageStage = "生图";
                imageRequestId = nanoid();
                setWorkingDetail(`正在生成${room.name}效果图（${index + 1}/${count}）${layoutNote}${perspectiveNote} · 请求编号 ${imageRequestId}`);
                const result = await imageGeneration.execute({ projectId, requestId: imageRequestId, operation: "edit", prompt, settings, references, referenceDescriptionsIncluded: true }, signal);
                imageStage = "保存候选";
                if (/^https?:\/\//i.test(result.dataUrl)) remoteResultUrl = result.dataUrl;
                setWorkingDetail(`正在读取返回的图片并保存${room.name}候选…`);
                await assertCadCurrent();
                assertRoomCurrent();
                const candidateName = `${room.name}${variant ? `-${variant.name}` : ""}-候选-${baseIndex + index + 1}`;
                if (!savedReferenceIds.size) {
                    for (const { id, dataUrl, name } of references) {
                        const structural = structuralIds.has(id);
                        if (!structural && !cadProducts.has(id)) continue;
                        const file = await readInteriorResultImage(dataUrl, `${candidateName}-${name}${structural ? ".png" : ""}`, signal);
                        const item = await importImage(projectId, file, signal);
                        assertRoomCurrent();
                        if (item.projectId !== projectId || item.kind !== "IMAGE") throw new Error("生图参考图保存结果无效。");
                        if (!imageAssetsRef.current.some((asset) => asset.assetId === item.assetId)) pendingAssetsRef.current.set(item.assetId, item);
                        savedReferenceIds.set(id, item.assetId);
                    }
                }
                const asset = await appendGeneratedAsset(result.dataUrl, `${candidateName}.png`, floorPlan.assetId, prompt, signal);
                assertRoomCurrent();
                const candidate: InteriorCandidate = {
                    assetId: asset.assetId, inputKey, prompt, model: settings.model, camera,
                    sourceAssetIds: [...new Set([floorPlan.assetId, ...references.map(({ id }) => savedReferenceIds.get(id) ?? id)])],
                    generationReferences: references.map(({ id, name }) => ({ assetId: savedReferenceIds.get(id) ?? id, label: name })),
                    ...(layoutAnalysisTimedOut ? { layoutAnalysisTimedOut: true } : {}),
                    ...(geometryEvidence ? { geometryEvidence } : {}),
                    ...(evidenceFurniture.length ? { furnitureMatches: evidenceFurniture.map((match) => {
                        const assetId = match.reference && savedReferenceIds.get(match.reference.assetId);
                        return assetId && match.reference ? { ...match, reference: { ...match.reference, assetId } } : match;
                    }) } : {}),
                    ...(variant ? { designVariant: { name: variant.name, style: variant.style, furniture: productReferences.filter(({ assetId }) => furnitureIds.has(assetId)) } } : {}),
                };
                setRooms((items) => items.map((item) => item.id === room.id ? { ...item, candidates: [...(item.candidates || []), candidate] } : item));
            }
            return layoutAnalysisTimedOut;
        } catch (cause) {
            const detail = cause instanceof Error ? cause.message : `${room.name}生成失败`;
            const message = imageRequestId ? `${detail}（请求编号 ${imageRequestId}）` : detail;
            if (!controller.signal.aborted && isCurrentWorkflowProject()) {
                setError(message, analyzingLayout ? "roomLayout" : furnitureMatchFailed ? "furnitureMatching"
                    : imageStage === "生图" ? "roomGateway" : imageStage === "保存候选" ? "roomSave" : "roomInput", remoteResultUrl);
            }
            if (fromAssistant) {
                const stage = analyzingLayout ? "布局分析" : furnitureMatchFailed ? "家具参考图匹配" : imageStage;
                throw stage ? new Error(`${stage}失败：${message}`) : cause;
            }
        } finally {
            execution?.signal?.removeEventListener("abort", abort);
            if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); setWorkingDetail(""); }
        }
    };
    const sections = useMemo<InteriorDocumentSection[]>(() => [{ title: "方案状态", details: missingDeliverables.length ? ["阶段草案，仅包含当前已采用内容。", `尚未完成采用：${missingDeliverables.join("、")}`] : ["当前房间清单中的方案均已采用。", "本设计文档用于方案沟通，不作为施工图或尺寸依据。"] }, { title: "户型图", imageAssetId: floorPlan?.assetId, details: [floorPlan?.name || "尚未选择", "AI 根据图中可见信息判断家具布置符号；家具符号不是建筑墙体或房间边界。", ...(selectedCadReference ? [`DXF 来源：${selectedCadReference.fileName}`, `来源图层：${selectedCadReference.layer || "全部图层"}`, `未支持的已解析图元：${selectedCadReference.skippedEntities} 个；线稿不等于完整施工图`] : [])] }, { title: "设计方向", details: [`全屋风格：${style}`, `房间数量：${rooms.length}`] }, ...(adoptedBird ? [{ title: "已采用全屋概念草案", imageAssetId: adoptedBird.assetId, workflowRef: { kind: "birdseye" as const }, details: ["用于沟通全屋色彩、材质与空间关系，不代表精确家具布局"] }] : []), ...rooms.flatMap((room) => {
        const candidate = adoptedRoom(room);
        if (!candidate) return [];
        const furnitureDetails = candidate.designVariant
            ? [`本套方案：${candidate.designVariant.name}`, `本套风格：${candidate.designVariant.style}`, ...candidate.designVariant.furniture.map((item) => `家具参考：${item.name}（${item.catalogId}） · ${roomFurnitureDimensions(item) || "未提供尺寸"}`)]
            : room.referenceAssetIds.map((id) => {
                const furniture = room.furnitureReferences?.find((item) => item.assetId === id);
                return furniture ? `家具参考：${furniture.name}${roomFurnitureDimensions(furniture) ? ` · 标称尺寸 ${roomFurnitureDimensions(furniture)}` : ""}` : `参考素材：${findAsset(id)?.name || id}`;
            });
        return [{ title: room.name, imageAssetId: candidate.assetId, workflowRef: { kind: "room" as const, roomId: room.id }, details: [`类型：${room.type}`, `房间位置来源：（${room.location?.origin === "cad" ? "CAD 边界" : room.location?.origin === "ai" ? "AI 初始定位" : "人工框选"}）`, (room.designPrompt ?? room.brief) || "延续全屋风格", "已采用房间效果图", ...furnitureDetails] }];
        }), ...(adoptedWholeHome ? [{ title: "全屋鸟瞰汇总", imageAssetId: adoptedWholeHome.assetId, workflowRef: { kind: "whole-home" as const }, details: ["由已采用房间效果图汇总生成，用于展示全屋风格与空间关系。", "不作为精确施工图、家具坐标或完整 CAD 还原依据。"] }] : [])], [adoptedBird, adoptedWholeHome, floorPlan?.assetId, floorPlan?.name, missingDeliverables, rooms, selectedCadReference, style]);
    const documentContent = documentDraft || createInteriorDesignDocument(documentTitle, sections);
    useEffect(() => {
        if (readyProjectId !== projectId || documentDraft || documentDirtyRef.current) return;
        setDocumentDraft(createInteriorDesignDocument(documentTitle, sections));
    }, [documentDraft, documentTitle, projectId, readyProjectId, sections]);
    useEffect(() => {
        if (readyProjectId !== projectId || !documentDraft || !adoptedWholeHome) return;
        const index = documentDraft.sections.findIndex((section) => section.workflowRef?.kind === "whole-home" || section.title === "全屋鸟瞰汇总");
        if (index >= 0) return;
        const section = { title: "全屋鸟瞰汇总", imageAssetId: adoptedWholeHome.assetId, workflowRef: { kind: "whole-home" as const }, details: ["由已采用房间效果图汇总生成，用于展示全屋风格与空间关系。", "不作为精确施工图、家具坐标或完整 CAD 还原依据。"] };
        setDocumentDraft(createInteriorDesignDocument(documentDraft.title, [...documentDraft.sections, section]));
    }, [adoptedWholeHome, documentDraft, projectId, readyProjectId]);
    const documentImageUpdates = documentOpen ? new Map(documentContent.sections.flatMap((section, index) => {
        const ref = section.workflowRef;
        if (!ref) return [];
        const currentAssetId = ref.kind === "room" ? adoptedRooms.find(({ room }) => room.id === ref.roomId)?.candidate?.assetId
            : ref.kind === "birdseye" ? adoptedBird?.assetId : adoptedWholeHome?.assetId;
        return currentAssetId && currentAssetId === section.imageAssetId ? [] : [[index, currentAssetId] as const];
    })) : undefined;
    useEffect(() => {
        if (readyProjectId !== projectId || !documentDraft) return;
        let changed = false;
        const nextSections = documentDraft.sections.map((section) => {
            if (section.title === "方案状态" && section.details.some((detail) => detail.includes("尚未完成采用："))) {
                const details = missingDeliverables.length ? ["阶段草案，仅包含当前已采用内容。", `尚未完成采用：${missingDeliverables.join("、")}`] : ["当前房间清单与全屋汇总均已采用。", "本设计文档用于方案沟通，不作为施工图或尺寸依据。"];
                if (details.length === section.details.length && details.every((detail, index) => detail === section.details[index])) return section;
                changed = true;
                return { ...section, details };
            }
            if (section.title === "户型图" && floorPlan && section.details[0] === "尚未选择") {
                changed = true;
                return { ...section, imageAssetId: floorPlan.assetId, details: [floorPlan.name, ...section.details.slice(1)] };
            }
            return section;
        });
        if (changed) setDocumentDraft(createInteriorDesignDocument(documentDraft.title, nextSections));
    }, [documentDraft, floorPlan?.assetId, floorPlan?.name, missingDeliverables, projectId, readyProjectId]);
    const missingImages = documentContent.sections.some((section) => section.imageAssetId && !findAsset(section.imageAssetId));
    const canExport = !busy && !missingImages;
    const persistWorkflow = async (next: InteriorWorkflowState, fromAssistant = false) => {
        assertCurrentWorkflowProject();
        if ((!fromAssistant && busy) || savingRefinement || controllerRef.current) return false;
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        try {
            await saveInteriorWorkflow(projectId, next);
            assertCurrentWorkflowProject(controller.signal);
            setSaveFailed(false);
            return true;
        } catch (cause) {
            if (!controller.signal.aborted && isCurrentWorkflowProject()) { setSaveFailed(true); setError("工作流保存失败，请检查浏览器存储空间后重试。"); }
            return false;
        } finally { if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); } }
    };
    const saveDocumentDraft = async () => {
        documentDirtyRef.current = true;
        documentSaveRetryRef.current = documentContent;
        const saved = await persistWorkflow({ ...workflowState, document: documentContent });
        if (saved) { documentSaveRetryRef.current = undefined; setDocumentDraft(documentContent); }
    };
    const retryWorkflowSave = async () => {
        const pendingDocument = documentSaveRetryRef.current;
        const saved = await persistWorkflow({ ...workflowState, ...(pendingDocument ? { document: pendingDocument } : {}) });
        if (saved && pendingDocument) {
            documentDirtyRef.current = true;
            documentSaveRetryRef.current = undefined;
            setDocumentDraft(pendingDocument);
        }
    };
    const removeCandidate = async (target: InteriorRefinementTarget, assetId: string) => {
        if (busy || controllerRef.current) return;
        try {
            const next = removeInteriorCandidate(workflowState, target, assetId);
            if (!await persistWorkflow(next)) return;
            setBirdseyeCandidates(next.birdseyeCandidates || []); setWholeHomeCandidates(next.wholeHomeCandidates || []); setRooms(next.rooms);
        } catch (cause) { setError(cause instanceof Error ? cause.message : "移出候选失败，请重试。"); }
    };
    const exportDocument = async () => {
        if (!canExport || controllerRef.current) return;
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        try { await downloadInteriorDocument(documentContent.title, documentContent.sections, new Map(imageAssets.map((asset) => [asset.assetId, asset.url])), controller.signal); }
        catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "设计文档导出失败，请重试。"); }
        finally { if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); } }
    };
    const exportDocumentDocx = async () => {
        if (!canExport || controllerRef.current) return;
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        try { await downloadInteriorDocumentDocx(documentContent.title, documentContent.sections, new Map(imageAssets.map((asset) => [asset.assetId, asset.url])), controller.signal); }
        catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Word 文档导出失败，请重试。"); }
        finally { if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); } }
    };
    const saveAssistantMaterials = (materials: InteriorAssistantAttachment[]) => {
        const scope = assistantMaterialsScopeRef.current;
        if (!scope || scope.projectId !== projectId || assistantMaterialsProjectRef.current !== projectId || readyProjectId !== projectId) return;
        const next = { ...workflowStateRef.current, rooms: storedRoomsRef.current, assistantMaterials: materials };
        workflowStateRef.current = next;
        setAssistantMaterials(materials);
        void saveInteriorWorkflow(projectId, next).then(() => {
            if (assistantMaterialsScopeRef.current === scope && assistantMaterialsProjectRef.current === projectId) setSaveFailed(false);
        }).catch(() => {
            if (assistantMaterialsScopeRef.current === scope && assistantMaterialsProjectRef.current === projectId) setSaveFailed(true);
        });
    };
    const generateDocument = async () => {
        if (busy || controllerRef.current) return;
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        try {
            const adoptedIds = new Set([floorPlanId, adoptedBird?.assetId, adoptedWholeHome?.assetId, ...rooms.map((room) => adoptedRoom(room)?.assetId)].filter((id): id is string => Boolean(id)));
            const visualReferences = (await Promise.all(documentContent.sections.flatMap((section, index) => {
                const assetId = section.imageAssetId;
                const asset = assetId && adoptedIds.has(assetId) ? findAsset(assetId) : undefined;
                if (!asset) return [];
                return [readInteriorAssetDataUrl(asset.url, controller.signal).then((dataUrl) => ({
                    sourceId: `section-${index}`,
                    assetId: asset.assetId,
                    sectionTitle: section.title,
                    name: asset.name,
                    role: asset.assetId === floorPlanId ? "户型图；请自动判断其中是否含家具布置符号，并区分家具与建筑结构" : section.workflowRef?.kind === "room" ? `${rooms.find((room) => section.workflowRef?.kind === "room" && room.id === section.workflowRef.roomId)?.name || section.title}已采用效果图` : section.title,
                    mimeType: asset.mimeType,
                    dataUrl,
                }))];
            })));
            const next = await generateInteriorDocument({ projectTitle, style, floorPlanName: floorPlan?.name, rooms: rooms.map((room) => ({ name: room.name, type: room.type, brief: room.designPrompt ?? room.brief, referenceNames: room.referenceAssetIds.map((id) => findAsset(id)?.name || id), referenceTags: room.referenceAssetIds.flatMap((id) => assetTags[id] || []) })), assetTags: Object.fromEntries(imageAssets.flatMap((asset) => assetTags[asset.assetId]?.length ? [[asset.name, assetTags[asset.assetId]]] : [])), visualReferences, currentDocument: documentContent }, controller.signal);
            assertCurrentWorkflowProject(controller.signal);
            documentDirtyRef.current = true;
            const currentWorkflow = { ...workflowStateRef.current, rooms: storedRoomsRef.current };
            const nextDocument = attachInteriorDocumentWorkflowRefs(next, currentWorkflow);
            documentSaveRetryRef.current = nextDocument;
            try {
                await saveInteriorWorkflow(projectId, { ...currentWorkflow, document: nextDocument });
                assertCurrentWorkflowProject(controller.signal);
            } catch (cause) {
                if (!controller.signal.aborted && isCurrentWorkflowProject()) setSaveFailed(true);
                throw new Error(cause instanceof Error ? `AI 文档已生成，但草稿保存失败：${cause.message}` : "AI 文档已生成，但草稿保存失败，请重试。 ");
            }
            setSaveFailed(false);
            documentSaveRetryRef.current = undefined;
            documentDirtyRef.current = true;
            setDocumentDraft(nextDocument);
        } catch (cause) {
            if (!controller.signal.aborted && isCurrentWorkflowProject()) setError(cause instanceof Error ? cause.message : "AI 文档生成失败，请稍后重试。保存成功前不会替换当前草稿。 ");
        } finally { if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); } }
    };
    const sendAssistantMessage = async (question: string, history: InteriorAssistantMessage[], attachments: InteriorAssistantAttachment[], signal: AbortSignal, toolResults?: InteriorAssistantToolResult[]) => {
        assertCurrentWorkflowProject(signal);
        if (!toolResults) importedAssistantAttachmentsRef.current.clear();
        furnitureSearchResultsForRequestRef.current = new Map([...furnitureSearchResultsRef.current].map(([roomId, items]) => [roomId, new Map(items)]));
        const rooms = roomsRef.current;
        const stage = stageRef.current;
        const assistantCurrentRoom = stage === 4 ? rooms.find((room) => room.id === activeRoomIdRef.current) || rooms[0] : undefined;
        const birdseyeCandidates = birdseyeCandidatesRef.current;
        const wholeHomeCandidates = wholeHomeCandidatesRef.current;
        const adoptedBird = currentCandidate(birdseyeCandidates, birdseyeAssetId, birdKey, getAvailableIds());
        const adoptedWholeHome = currentCandidate(wholeHomeCandidates, wholeHomeAssetId, wholeHomeKeyForRooms(rooms), getAvailableIds());
        const canGenerateWholeHome = Boolean(floorPlan && rooms.length && rooms.every((room) => adoptedRoom(room)));
        const floorPlanAnnotations = rooms.filter((room) => isRoomLocationValid(room.location, floorPlanId)).map((room) => ({ id: room.id, name: room.name, location: room.location! }));
        const imageAssets = [...new Map([...imageAssetsRef.current, ...pendingAssetsRef.current.values()].filter((asset) => asset.projectId === projectId).map((asset) => [asset.assetId, asset])).values()];
        const snapshot = getAgentContext()?.snapshot || null;
        const selectedNodes = snapshot?.nodes.filter((node) => snapshot.selectedNodeIds.includes(node.id)) || [];
        const selectedIds = new Set([...(canvasSelection.projectId === projectId ? canvasSelection.imageAssetIds : []), ...selectedNodes.flatMap((node) => [node.metadata?.assetId, ...(node.metadata?.images || []).filter((image: { status: string }) => image.status === "success").map((image: { assetId?: string }) => image.assetId)].filter((id): id is string => Boolean(id)))]);
        const assistantAssetRoles = getAssistantAssetRoles(stage, rooms, selectedIds);
        const document = documentDraftRef.current || documentContent;
        const includedAssets = imageAssets.filter((asset) => assistantAssetRoles.has(asset.assetId));
        const visualAssets = getAssistantVisualAssets(stage, includedAssets, assistantAssetRoles);
        let images = await Promise.all(visualAssets.map(async (asset) => {
            signal.throwIfAborted();
            const activeLocationRoom = asset.assetId === floorPlanId && assistantCurrentRoom && isRoomLocationValid(assistantCurrentRoom.location, floorPlanId) ? assistantCurrentRoom : undefined;
            if (activeLocationRoom?.location) {
                const annotations = rooms.filter((room) => room.id !== activeLocationRoom.id && isRoomLocationValid(room.location, floorPlanId)).map((room) => ({ name: room.name, location: room.location! }));
                return { assetId: asset.assetId, name: asset.name, role: [...(assistantAssetRoles.get(asset.assetId) || [])].join("、"), tags: assetTags[asset.assetId] || [], dataUrl: await createRoomLocationReference(asset.url, activeLocationRoom.location, signal, activeLocationRoom.name, annotations, { preservePlanDetails: true, camera: getRoomCamera(activeLocationRoom, floorPlanId) }) };
            }
            const response = await fetch(asset.url, { signal });
            if (!response.ok) throw new Error(`无法读取素材图片：${asset.name}`);
            const blob = await response.blob();
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(new Error(`无法读取素材图片：${asset.name}`));
                reader.readAsDataURL(blob);
            });
            return { assetId: asset.assetId, name: asset.name, role: [...(assistantAssetRoles.get(asset.assetId) || [])].join("、"), tags: assetTags[asset.assetId] || [], dataUrl };
        }));
        assertCurrentWorkflowProject(signal);
        const furnitureSearches = (toolResults || []).filter((step) => step.operation === "search_furniture" && step.status === "applied" && Array.isArray(step.result?.furnitureItems));
        if (furnitureSearches.length) {
            const catalog = await furnitureCatalog.list(signal);
            assertCurrentWorkflowProject(signal);
            const visualAssetIds = new Set(visualAssets.map((asset) => asset.assetId));
            const referencedCatalogIds = new Set(rooms.flatMap((room) => (room.furnitureReferences || []).filter((item) => visualAssetIds.has(item.assetId)).map((item) => item.catalogId)));
            const catalogById = new Map(catalog.map((item) => [item.id, item]));
            const shown = new Set(referencedCatalogIds);
            const searches = furnitureSearches.map((step) => {
                const items = (step.result!.furnitureItems as Array<{ catalogId: string }>).flatMap(({ catalogId }) => {
                    const item = catalogById.get(catalogId);
                    if (!item || shown.has(catalogId)) return [];
                    shown.add(catalogId);
                    return [item];
                });
                return { items, search: step.result!.furnitureSearch as { roomName?: string; query?: string } };
            });
            const furnitureImages = await Promise.allSettled(searches.map(async ({ items, search }, index) => {
                const preview = await createFurnitureCatalogPreview(items, furnitureCatalog, signal);
                return preview ? { assetId: `furniture-search:${index}`, name: `${search?.roomName || "房间"} · ${search?.query || "家具"}候选拼图`, role: "家具库检索候选（商品 ID 标在各图下方）", tags: preview.catalogIds, dataUrl: preview.dataUrl } : undefined;
            }));
            assertCurrentWorkflowProject(signal);
            images = [...images, ...furnitureImages.flatMap((result) => result.status === "fulfilled" && result.value ? [result.value] : [])];
        }
        assertCurrentWorkflowProject(signal);
        const request: InteriorAssistantRequest = {
            projectTitle,
            style,
            workflowStage: stage === 3 ? "全屋概念草案" : stage === 4 ? "房间设计" : stage === 5 ? "全屋鸟瞰汇总" : "户型与全屋要求",
            currentRoom: assistantCurrentRoom ? {
                id: assistantCurrentRoom.id,
                name: assistantCurrentRoom.name,
                type: assistantCurrentRoom.type,
                brief: assistantCurrentRoom.designPrompt ?? assistantCurrentRoom.brief,
                furniturePlan: assistantCurrentRoom.furniturePlan,
                furniturePlanSource: assistantCurrentRoom.furniturePlanSource,
                camera: getRoomCamera(assistantCurrentRoom, floorPlanId),
                status: roomStatus(assistantCurrentRoom),
                locationStatus: !isRoomLocationValid(assistantCurrentRoom.location, floorPlanId) ? "待设置位置" : assistantCurrentRoom.location?.origin === "ai" ? "已定位（AI 估计，可直接使用）" : "已定位",
                ...(assistantCurrentRoom.location ? { location: { origin: assistantCurrentRoom.location.origin, points: assistantCurrentRoom.location.points } } : {}),
                references: assistantCurrentRoom.referenceAssetIds.map((id) => ({ name: findAsset(id)?.name || id, tags: assetTags[id] || [] })),
                furniture: (assistantCurrentRoom.furnitureReferences || []).map((item) => ({ name: item.name, category: furnitureCategory(item), variant: item.variant, dimensions: roomFurnitureDimensions(item), styleTags: item.style_tags, materialTags: item.material_tags, colorTags: item.color_tags, roomTags: item.room_tags, functionTags: item.function_tags, visualDescription: item.visual_description, assetId: item.assetId })),
                candidates: (assistantCurrentRoom.candidates || []).map((candidate) => ({ assetId: candidate.assetId, name: findAsset(candidate.assetId)?.name || candidate.assetId })),
                ...(adoptedRoom(assistantCurrentRoom) ? { adoptedImageName: findAsset(adoptedRoom(assistantCurrentRoom)!.assetId)?.name } : {}),
            } : undefined,
            floorPlanAnnotations: floorPlanAnnotations.map(({ id, name, location }) => ({ roomId: id, roomName: name, origin: location.origin, points: location.points })),
            generationSettings: { model: imageConfig.model, quality: imageConfig.quality, size: imageConfig.size, count: stage === 4 ? 1 : imageCount, background: imageConfig.background || "默认" },
            floorPlanName: floorPlan?.name,
            cad: cadPlan ? { fileName: cadPlan.fileName, layer: selectedCadReference?.layer, skippedEntities: cadPlan.skippedEntities, outlines: cadPlan.outlines.map(({ layer, closed, area }) => ({ layer, closed, area })) } : undefined,
            birdseye: { status: adoptedBird ? "全屋概念草案已采用" : birdseyeCandidates.length ? "有待确认全屋概念草案" : "暂无全屋概念草案", candidateNames: birdseyeCandidates.map((candidate) => findAsset(candidate.assetId)?.name || candidate.assetId), adoptedImageName: adoptedBird ? findAsset(adoptedBird.assetId)?.name : undefined },
            wholeHome: { status: adoptedWholeHome ? "全屋汇总已采用" : wholeHomeCandidates.length ? "有待确认全屋汇总" : canGenerateWholeHome ? "房间均已采用，可生成汇总" : "待完成房间方案", candidateNames: wholeHomeCandidates.map((candidate) => findAsset(candidate.assetId)?.name || candidate.assetId), adoptedImageName: adoptedWholeHome ? findAsset(adoptedWholeHome.assetId)?.name : undefined },
        rooms: rooms.map((room) => ({ id: room.id, name: room.name, type: room.type, brief: room.designPrompt ?? room.brief, furniturePlan: room.furniturePlan, furniturePlanSource: room.furniturePlanSource, referenceNames: room.referenceAssetIds.map((id) => findAsset(id)?.name || id), referenceTags: room.referenceAssetIds.flatMap((id) => assetTags[id] || []), furniture: (room.furnitureReferences || []).map((item) => ({ name: item.name, category: furnitureCategory(item), variant: item.variant, dimensions: roomFurnitureDimensions(item), styleTags: item.style_tags, materialTags: item.material_tags, colorTags: item.color_tags, roomTags: item.room_tags, functionTags: item.function_tags, visualDescription: item.visual_description, assetId: item.assetId })), status: roomStatus(room), candidateCount: room.candidates?.length || 0, candidates: (room.candidates || []).map((candidate) => ({ assetId: candidate.assetId, name: findAsset(candidate.assetId)?.name || candidate.assetId })), adoptedImageName: adoptedRoom(room) ? findAsset(adoptedRoom(room)!.assetId)?.name : undefined })),
            assets: includedAssets.map((asset) => ({ assetId: asset.assetId, name: asset.name, kind: asset.kind, tags: assetTags[asset.assetId] || [], role: [...(assistantAssetRoles.get(asset.assetId) || [])].join("、") || undefined })),
            selectedAsset: selectedImage ? { assetId: selectedImage.assetId, name: selectedImage.name, role: [...(assistantAssetRoles.get(selectedImage.assetId) || [])].join("、"), tags: assetTags[selectedImage.assetId] || [] } : undefined,
            canvas: {
                title: snapshot?.title || projectTitle,
                nodeCount: snapshot?.nodes.length || projectNodes.length,
                connectionCount: snapshot?.connections.length || projectConnections.length,
                selectedNodeIds: snapshot?.selectedNodeIds || canvasSelection.nodeIds,
                selectedNodeTitles: selectedNodes.map((node) => node.title),
                selectedNodes: selectedNodes.map((node) => ({ id: node.id, type: node.type, title: node.title, prompt: node.metadata?.composerContent || node.metadata?.prompt, assetIds: [...new Set([node.metadata?.assetId, ...(node.metadata?.images || []).filter((image) => image.status === "success").map((image) => image.assetId)].filter((id): id is string => Boolean(id)))] })),
                connections: (snapshot?.connections || projectConnections).map(({ fromNodeId, toNodeId }) => ({ fromNodeId, toNodeId })),
                viewport: snapshot?.viewport || { x: 0, y: 0, k: 1 },
            },
            document: { title: document.title, sections: document.sections.map(({ title, details, imageAssetId }) => ({ title, details, imageAssetId })) },
            question,
            history,
            images,
            attachments: attachments.map((attachment) => {
                const requestAttachment = { ...attachment };
                delete requestAttachment.projectAssetId;
                return requestAttachment;
            }),
            toolResults,
        };
        assertCurrentWorkflowProject(signal);
        return generateInteriorDesignAdvice(request, signal);
    };
    const applyAssistantToolCall = async (call: InteriorAssistantToolCall, attachments: InteriorAssistantAttachment[], signal: AbortSignal, onStep?: (step: InteriorAssistantToolStep) => void): Promise<InteriorAssistantToolStep[] | void> => {
        assertCurrentWorkflowProject(signal);
        if (call.name === "interior_ops") {
            const importedAttachments = importedAssistantAttachmentsRef.current;
            const steps: InteriorAssistantToolStep[] = [];
            const completeStep = (step: InteriorAssistantToolStep) => {
                steps.push(step);
                onStep?.(step);
            };
            for (const op of call.workflowOps || []) {
                if (signal.aborted || !isCurrentWorkflowProject()) {
                    completeStep({ operation: op.type, status: "failed", error: "操作已取消，后续步骤未执行。" });
                    continue;
                }
                const beforeAssets = getAvailableIds();
                const beforeRoomIds = new Set(roomsRef.current.map((room) => room.id));
                let operationExtra: Record<string, unknown> = {};
                const operationResult = () => ({
                    rooms: roomsRef.current.filter((room) => "roomId" in op ? room.id === op.roomId : op.type === "detect_rooms" ? !beforeRoomIds.has(room.id) : false).map((room) => ({
                        id: room.id, name: room.name, type: room.type, brief: room.designPrompt ?? room.brief, status: roomStatus(room), location: room.location, furniturePlan: room.furniturePlan, furniturePlanSource: room.furniturePlanSource,
                        referenceAssetIds: room.referenceAssetIds,
                        furniture: (room.furnitureReferences || []).map((item) => ({ catalogId: item.catalogId, name: item.name, category: furnitureCategory(item), variant: item.variant, dimensions: roomFurnitureDimensions(item), styleTags: item.style_tags, materialTags: item.material_tags, colorTags: item.color_tags, roomTags: item.room_tags, functionTags: item.function_tags, visualDescription: item.visual_description })),
                        candidates: (room.candidates || []).map((candidate) => ({
                            assetId: candidate.assetId,
                            name: findAsset(candidate.assetId)?.name,
                            current: Boolean(currentCandidate([candidate], candidate.assetId, roomKey(room), getAvailableIds())),
                            ...(!beforeAssets.has(candidate.assetId) && candidate.furnitureMatches ? {
                                furnitureMatches: candidate.furnitureMatches.map(({ category, reference, issue }) => ({ category, referenceName: reference?.name, referenceSource: reference?.source, issue })),
                            } : {}),
                        })),
                        adoptedAssetId: adoptedRoom(room)?.assetId,
                    })),
                    createdAssets: [...getAvailableIds()].filter((id) => !beforeAssets.has(id)).map((assetId) => ({ assetId, name: findAsset(assetId)?.name })),
                    ...(op.type === "generate_concept" ? { candidates: birdseyeCandidatesRef.current.map(({ assetId }) => ({ assetId, name: findAsset(assetId)?.name })) } : {}),
                    ...(op.type === "generate_whole_home" ? { candidates: wholeHomeCandidatesRef.current.map(({ assetId }) => ({ assetId, name: findAsset(assetId)?.name })) } : {}),
                    activeRoomId: activeRoomIdRef.current,
                });
                try {
                    assertCurrentWorkflowProject(signal);
                    const operationRooms = roomsRef.current;
                    if (op.type === "detect_rooms") {
                    await detectRooms(true);
                    } else if (op.type === "select_room") {
                    const room = operationRooms.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”，未执行后续操作。`);
                    setStage(4); setActiveRoomId(op.roomId); setInspector("assistant");
                    const asset = adoptedRoom(room) ? findAsset(adoptedRoom(room)!.assetId) : floorPlan;
                    if (asset) onOpenCanvas(asset);
                } else if (op.type === "update_room") {
                    const room = operationRooms.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”。`);
                    if (op.patch.type && !["客厅", "卧室", "餐厨", "书房", "卫生间", "阳台", "玄关", "其他"].includes(op.patch.type)) throw new Error(`“${op.patch.type}”不是可用的房间类型。`);
                    if (op.patch.name !== undefined && !op.patch.name.trim()) throw new Error("房间名称不能为空。");
                    setRooms((items) => items.map((item) => item.id === op.roomId ? {
                        ...item,
                        ...op.patch,
                        ...(op.patch.brief !== undefined && item.designPrompt !== undefined ? { designPrompt: op.patch.brief } : {}),
                        ...(op.patch.name !== undefined || op.patch.type !== undefined ? {
                            resultAssetId: undefined, layoutAnalysis: undefined,
                            ...(item.furniturePlanSource === "manual" ? {} : { furniturePlan: undefined, furniturePlanSource: undefined }),
                        } : {}),
                    } : item));
                } else if (op.type === "search_furniture") {
                    const room = roomsRef.current.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”，未执行家具搜索。`);
                    const catalog = await furnitureCatalog.list(signal);
                    assertCurrentWorkflowProject(signal);
                    const result = searchFurnitureCatalog(catalog, { query: op.query, group: op.group, preferences: op.preferences, maxWidthM: op.maxWidthM, maxDepthM: op.maxDepthM });
                    const searchedItems = furnitureSearchResultsRef.current.get(room.id) || new Map<string, FurnitureCatalogItem>();
                    result.items.forEach((item) => searchedItems.set(item.id, item));
                    furnitureSearchResultsRef.current.set(room.id, searchedItems);
                    operationExtra = {
                        furnitureSearch: { roomId: room.id, roomName: room.name, query: op.query, group: op.group, preferences: op.preferences, totalMatches: result.totalMatches, truncated: result.truncated, ...(result.rankedByCategory && result.relaxed ? { note: "按实际品类召回，颜色和材质偏好用于排序；不表示每件商品都符合全部偏好，风格请结合候选图片判断。" } : {}) },
                        furnitureItems: result.items.map((item) => ({ catalogId: item.id, name: item.name, category: furnitureCategory(item), type: item.type, group: item.group, variant: item.variant, shape: item.shape, colorCodes: item.colorCodes, styleTags: item.styleTags, materialTags: item.materialTags, colorTags: item.colorTags, roomTags: item.roomTags, functionTags: item.functionTags, searchAliases: item.searchAliases, visualDescription: item.visualDescription, productUrl: item.productUrl, dimensions: furnitureDimensions(item), imageUrl: furnitureImageUrl(item) })),
                    };
                } else if (op.type === "add_furniture_to_room") {
                    const room = roomsRef.current.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”，未加入家具。`);
                    const item = furnitureSearchResultsForRequestRef.current.get(room.id)?.get(op.catalogId);
                    if (!item) throw new Error("只能加入本次对话已搜索到的家具；请先按商品名称或特征搜索。");
                    setStage(4); setActiveRoomId(room.id); setInspector("assistant");
                    if (room.furnitureReferences?.some((reference) => reference.catalogId === item.id)) operationExtra = { furniture: { catalogId: item.id, name: item.name, status: "已关联到当前房间" } };
                    else {
                        const added = await addFurnitureReference(room, item);
                        assertCurrentWorkflowProject(signal);
                        if (!added) throw new Error(`家具“${item.name}”加入失败。`);
                        operationExtra = { furniture: { catalogId: item.id, name: item.name, status: "已加入当前房间参考" } };
                    }
                } else if (op.type === "attach_asset_to_room") {
                    const room = operationRooms.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”，未关联素材。`);
                    const asset = findAsset(op.assetId);
                    if (!asset) throw new Error(`项目素材“${op.assetName}”已不存在，未关联素材。`);
                    addRoomReferenceAssetId(room.id, asset.assetId);
                } else if (op.type === "import_attachment_to_room") {
                    const room = operationRooms.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”，未导入附件。`);
                    const attachment = attachments.find((item) => item.id === op.attachmentId && item.kind === "image" && item.status === "ready" && item.dataUrl);
                    if (!attachment) throw new Error(`找不到当前可用图片材料“${op.attachmentName}”，或材料不是可用图片。`);
                    let asset = importedAttachments.get(attachment.id);
                    if (!asset && attachment.projectAssetId) asset = findAsset(attachment.projectAssetId);
                    if (asset?.projectId !== projectId) asset = undefined;
                    if (!asset) {
                        const response = await fetch(attachment.dataUrl!, { signal });
                        if (!response.ok) throw new Error(`无法读取图片附件“${attachment.name}”。`);
                        const blob = await response.blob();
                        assertCurrentWorkflowProject(signal);
                        const file = new File([blob], attachment.name, { type: attachment.mimeType || blob.type || "image/png" });
                        asset = await importImage(projectId, file, signal);
                        assertCurrentWorkflowProject(signal);
                    }
                    if (!imageAssetsRef.current.some((item) => item.assetId === asset!.assetId)) pendingAssetsRef.current.set(asset!.assetId, asset!);
                    importedAttachments.set(attachment.id, asset!);
                    if (attachment.projectAssetId !== asset!.assetId) {
                        const materials = workflowStateRef.current.assistantMaterials || [];
                        saveAssistantMaterials(materials.map((item) => item.id === attachment.id ? { ...item, projectAssetId: asset!.assetId } : item));
                    }
                    addRoomReferenceAssetId(room.id, asset!.assetId);
                } else if (op.type === "archive_selected_result_to_room") {
                    const room = operationRooms.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”，未归档画布结果。`);
                    if (!roomReady(room)) throw new Error(`${op.roomName}的名称、类型或户型位置缺失，不能归档候选。`);
                    if (!selectedImageId || !selectedImage || selectionContext?.kind !== "design" || !selectionContext.derived || selectionContext.owners.length !== 1) throw new Error("当前选中图片没有唯一的画布来源候选，不能自动归档；请从候选列表选择来源后再精修。 ");
                    const owner = selectionContext.owners[0];
                    const sourceKey = owner.target.kind === "birdseye" ? birdKey : owner.target.kind === "whole-home" ? wholeHomeKeyForRooms(operationRooms) : roomKey(operationRooms.find((item) => owner.target.kind === "room" && item.id === owner.target.roomId) || room);
                    const snapshot = getProject(projectId);
                    const nodes = snapshot?.nodes || projectNodes;
                    const connections = snapshot?.connections || projectConnections;
                    if (!refinementAssetIds(owner.candidate.assetId, nodes, connections).has(selectedImageId)) throw new Error("未找到当前图片与来源候选的画布血缘关系，未归档。 ");
                    const node = nodes.find((item) => item.metadata?.assetId === selectedImageId || item.metadata?.images?.some((image: { assetId?: string; status: string }) => image.assetId === selectedImageId && image.status === "success"));
                    const candidate = createRefinementCandidate(owner.candidate, selectedImageId, sourceKey, room.candidates || [], getAvailableIds(), { sourceAssetId: owner.candidate.assetId, nodeId: node?.id, relation: "recorded", note: "由方案助手根据当前选中画布结果归档" }, node?.metadata?.model || imageConfig.model, { candidateInputKey: roomKey(room), editMetadata: node?.metadata });
                    setRooms((items) => items.map((item) => item.id === room.id ? { ...item, candidates: [...(item.candidates || []), candidate] } : item));
                } else if (op.type === "generate_room_variants") {
                    if (!operationRooms.some((room) => room.id === op.roomId)) throw new Error(`找不到房间“${op.roomName}”。`);
                    const variants: Array<{ name: string; style: string; status: "applied" | "failed"; assetIds: string[]; error?: string }> = [];
                    for (const variant of op.variants) {
                        assertCurrentWorkflowProject(signal);
                        const room = roomsRef.current.find((item) => item.id === op.roomId);
                        if (!room) throw new Error(`找不到房间“${op.roomName}”。`);
                        const before = new Set((room.candidates || []).map((item) => item.assetId));
                        try {
                            await generateRoom(room, true, undefined, { variant, signal });
                            assertCurrentWorkflowProject(signal);
                            const assetIds = (roomsRef.current.find((item) => item.id === room.id)?.candidates || []).filter((item) => !before.has(item.assetId)).map((item) => item.assetId);
                            if (!assetIds.length) throw new Error("未生成有效候选。");
                            variants.push({ name: variant.name, style: variant.style, status: "applied", assetIds });
                        } catch (cause) {
                            assertCurrentWorkflowProject(signal);
                            variants.push({ name: variant.name, style: variant.style, status: "failed", assetIds: [], error: cause instanceof Error ? cause.message : "方案生成失败。" });
                        }
                    }
                    operationExtra = { variants };
                    const failedCount = variants.filter((item) => item.status === "failed").length;
                    if (failedCount) {
                        completeStep({ operation: op.type, status: "failed", result: { ...operationResult(), ...operationExtra }, error: `${variants.length - failedCount}/${variants.length} 套已完成，${failedCount} 套失败；已完成候选保留，不自动重做。` });
                        continue;
                    }
                } else if (op.type === "generate_room") {
                    const room = operationRooms.find((item) => item.id === op.roomId);
                    if (!room) throw new Error(`找不到房间“${op.roomName}”。`);
                    const layoutTimedOut = await generateRoom(room, true, op.prompt, { signal });
                    assertCurrentWorkflowProject(signal);
                    const generatedCandidates = (roomsRef.current.find((item) => item.id === room.id)?.candidates || [])
                        .filter(({ assetId }) => !beforeAssets.has(assetId))
                        .map(({ assetId }) => ({ assetId, name: findAsset(assetId)?.name || assetId }));
                    if (!generatedCandidates.length) throw new Error("未保存新的房间候选。");
                    operationExtra = {
                        generatedNames: generatedCandidates.map(({ name }) => name),
                        generatedCandidates,
                        ...(layoutTimedOut ? { layoutNote: "房间布局分析超时，已沿用标注户型、已有拍摄方向和现有设计要求生成候选。" } : {}),
                    };
                } else if (op.type === "adopt_room_candidate") {
                    const room = operationRooms.find((item) => item.id === op.roomId);
                    const candidate = room?.candidates?.find((item) => item.assetId === op.assetId);
                    if (!room || !candidate) throw new Error(`找不到${op.roomName}的候选图片。`);
                    if (controllerRef.current || savingRefinement) throw new Error("工作流正在处理其他操作，请稍后采用候选。");
                    if (!roomReady(room) || !currentCandidate([candidate], candidate.assetId, roomKey(room), getAvailableIds())) throw new Error(`${op.roomName}的名称、类型或户型位置缺失，或该候选已不符合当前设计条件。`);
                    setRooms((items) => items.map((item) => item.id === room.id ? { ...item, resultAssetId: candidate.assetId } : item));
                } else if (op.type === "generate_concept") {
                    await generateBirdseye(true);
                    assertCurrentWorkflowProject(signal);
                    } else if (op.type === "generate_whole_home") {
                    await generateWholeHome(true, op.count);
                    assertCurrentWorkflowProject(signal);
                    operationExtra = { generatedNames: wholeHomeCandidatesRef.current.filter(({ assetId }) => !beforeAssets.has(assetId)).map(({ assetId }) => findAsset(assetId)?.name || assetId) };
                    }
                    assertCurrentWorkflowProject(signal);
                    completeStep({ operation: op.type, status: "applied", result: { ...operationResult(), ...operationExtra } });
                } catch (cause) {
                    completeStep({ operation: op.type, status: "failed", ...(!isCurrentWorkflowProject() ? {} : { result: operationResult() }), error: cause instanceof Error ? cause.message : "操作执行失败。" });
                }
            }
            return steps;
        }
        if (call.name === "canvas_ops") {
            assertCurrentWorkflowProject(signal);
            const context = getAgentContext();
            if (!context) throw new Error("当前画布尚未准备好，请稍后重试。");
            if (context.snapshot.projectId !== projectId) throw new Error("画布项目仍在切换，请稍后重试。");
            if (!call.ops?.length) throw new Error("AI 没有提供可执行的画布操作。");
            const snapshot = context.applyOps(call.ops);
            return [{ operation: "canvas_ops", status: "applied", result: {
                nodes: snapshot.nodes.map(({ id, type, title, metadata }) => ({ id, type, title, assetId: metadata?.assetId })),
                connections: snapshot.connections.map(({ fromNodeId, toNodeId }) => ({ fromNodeId, toNodeId })),
                selectedNodeIds: snapshot.selectedNodeIds,
                generationStatus: call.ops.some((op) => op.type === "run_generation") ? "已触发生成，尚未收到生成结果，不能视作候选已完成" : undefined,
            } }];
        }
        const patch = call.patch;
        if (!patch) throw new Error("AI 没有提供可应用的文档内容。");
        assertCurrentWorkflowProject(signal);
        const currentDocument = documentDraftRef.current || documentContent;
        const validAssetIds = getAvailableIds();
        const updates = patch.sections?.map((section) => {
            const title = typeof section.title === "string" && section.title.trim() ? section.title.trim() : "未命名章节";
            const previousIndex = section.sourceTitle ? currentDocument.sections.findIndex((item) => item.title === section.sourceTitle) : -1;
            const matchingIndex = previousIndex >= 0 ? previousIndex : currentDocument.sections.findIndex((item) => item.title === title);
            const previous = matchingIndex >= 0 ? currentDocument.sections[matchingIndex] : undefined;
            const imageAssetId = typeof section.imageAssetId === "string" && validAssetIds.has(section.imageAssetId)
                ? section.imageAssetId
                : previous?.imageAssetId;
            const workflowRef = imageAssetId === previous?.imageAssetId ? previous?.workflowRef : undefined;
            return {
                index: matchingIndex,
                title,
                section: {
                    title,
                    details: Array.isArray(section.details) ? section.details.filter((detail): detail is string => typeof detail === "string" && Boolean(detail.trim())).map((detail) => detail.trim()) : previous?.details || [],
                    ...(imageAssetId ? { imageAssetId } : {}),
                    ...(workflowRef ? { workflowRef } : {}),
                } as InteriorDocumentSection,
            };
        });
        const updatesByIndex = new Map<number, InteriorDocumentSection>();
        const additions: InteriorDocumentSection[] = [];
        for (const update of updates || []) {
            if (update.index < 0) additions.push(update.section);
            else updatesByIndex.set(update.index, update.section);
        }
        const sections = patch.replaceSections === true
            ? (updates || []).map(({ section }) => section)
            : [...currentDocument.sections.map((section, index) => updatesByIndex.get(index) || section), ...additions];
        const patchedDocument = { ...currentDocument, ...(typeof patch.title === "string" && patch.title.trim() ? { title: patch.title.trim() } : {}), ...(sections.length ? { sections } : {}), updatedAt: new Date().toISOString() };
        const currentWorkflow = { ...workflowStateRef.current, rooms: storedRoomsRef.current };
        const nextDocument = attachInteriorDocumentWorkflowRefs(patchedDocument, currentWorkflow);
        assertCurrentWorkflowProject(signal);
        documentSaveRetryRef.current = nextDocument;
        if (!await persistWorkflow({ ...currentWorkflow, document: nextDocument }, true)) throw new Error("文档草稿保存失败，请重试。");
        assertCurrentWorkflowProject(signal);
        documentSaveRetryRef.current = undefined;
        documentDirtyRef.current = true;
        setDocumentDraft(nextDocument);
        setDocumentOpen(true);
        return [{ operation: "document_patch", status: "applied", result: { title: nextDocument.title, sections: nextDocument.sections.map(({ title, imageAssetId }) => ({ title, imageAssetId })), saved: true } }];
    };
    const activeRoom = stage === 4 ? rooms.find((room) => room.id === activeRoomId) || rooms[0] : undefined;
    const activeRoomPlanOnly = activeRoom?.usePlanOnlyGeneration !== false;
    const canAdoptCadCrop = Boolean(cadFloorPlanCrop
        && (!projectCadDrawing?.adoptedFromRevision || projectCadDrawing.registration?.floorPlanId !== floorPlanId));
    const activeCadVariant = activeProjectCadPlanVariant(projectCadDrawing);
    const canRestoreCadWorkspace = Boolean(activeCadVariant?.registration && cadPlanWorkspaces.some(({ floorPlanId }) =>
        floorPlanId === activeCadVariant.registration?.floorPlanId));
    const activeRoomCadRevision = activeRoom && roomCadRevision(projectCadDrawing, activeRoom, floorPlanId);
    const activeRoomMatchKey = activeRoom ? roomFurnitureMatchKey(
        roomKey(activeRoom), activeRoomPlanOnly ? [] : [...new Set(activeRoom.referenceAssetIds)].filter((id) => id !== floorPlanId),
        assetTags, knownFurniture, !activeRoomPlanOnly && activeRoom.useAiFurnitureMatching === true,
    ) : undefined;
    const visibleFurnitureMatches = furnitureMatchPreview?.key === activeRoomMatchKey ? furnitureMatchPreview?.items : undefined;
    const activeRoomPreview = activeRoom && roomGenerationPreview?.roomId === activeRoom.id ? roomGenerationPreview : undefined;
    const staleRoomPreview = activeRoomPreview && (
        activeRoomPreview.key !== activeRoomMatchKey
        || activeRoomPreview.planRevision !== (activeRoom && getPlanRevision(activeRoom))
        || activeRoomPreview.cadRevision !== activeRoomCadRevision
        || activeRoomPreview.planOnly !== activeRoomPlanOnly
        || activeRoomPreview.usePerspectiveDraft !== (!activeRoomPlanOnly && (Boolean(activeRoomPreview.planRevision) || activeRoom?.usePerspectiveDraft !== false))
        || activeRoomPreview.count !== imageCount
        || activeRoomPreview.annotationKey !== JSON.stringify(floorPlanAnnotations.filter(({ id }) => id !== activeRoomPreview.roomId))
        || activeRoomPreview.settings.model !== imageConfig.model || activeRoomPreview.configuredSize !== imageConfig.size
        || activeRoomPreview.settings.quality !== imageConfig.quality || activeRoomPreview.settings.background !== imageConfig.background
        || activeRoomPreview.references.slice(activeRoomPreview.structuralReferenceCount).some(({ id }) => !findAsset(id)
            && !projectCadDrawing?.furnitureProducts?.some(({ catalogId }) => cadFurnitureReferenceId(catalogId) === id))
    );
    const hasRoomLayout = Boolean(activeRoom && getPlanEntities(activeRoom).length);
    const canReviewRoomInput = Boolean(activeRoom && !busy && floorPlan && roomReady(activeRoom) && (!activeRoom.useFloorPlanLayout || hasRoomLayout));
    const roomFurnitureOptions = activeRoom?.referenceAssetIds.flatMap((assetId) => {
        const asset = findAsset(assetId);
        const product = knownFurniture.get(assetId);
        return asset && assetId !== floorPlanId ? [{ value: assetId, label: product ? [furnitureCategory(product), product.name, product.catalogId].filter(Boolean).join(" · ") : asset.name }] : [];
    }) || [];
    const showingBird = stage === 3;
    const showingWholeHome = stage === 5;
    const ready = Boolean(projectId) && readyProjectId === projectId && !loading;
    const selectedTarget: InteriorRefinementTarget = showingBird || (!showingWholeHome && !activeRoom) ? { kind: "birdseye" } : showingWholeHome ? { kind: "whole-home" } : { kind: "room", roomId: activeRoom!.id };
    const selectedCandidates = selectedTarget.kind === "birdseye" ? birdseyeCandidates : selectedTarget.kind === "whole-home" ? wholeHomeCandidates : activeRoom?.candidates || [];
    const selectedKey = selectedTarget.kind === "birdseye" ? birdKey : selectedTarget.kind === "whole-home" ? wholeHomeKey : activeRoom ? roomKey(activeRoom) : "";
    const selectedAdopted = selectedTarget.kind === "birdseye" ? adoptedBird : selectedTarget.kind === "whole-home" ? adoptedWholeHome : activeRoom ? adoptedRoom(activeRoom) : undefined;
    const selectedTitle = selectedTarget.kind === "birdseye" ? "全屋概念草案" : selectedTarget.kind === "whole-home" ? "全屋鸟瞰汇总" : activeRoom?.name || "房间";
    const openSection = (nextStage: number, roomId?: string, focus = true) => {
        setRoomGenerationPreview(undefined);
        setStage(nextStage);
        setActiveRoomId(roomId);
        setInspector("project");
        setRightPanelRequest((request) => request + 1);
        if (!focus) return;
        const room = rooms.find((item) => item.id === roomId);
        const candidate = nextStage === 3 ? adoptedBird || [...birdseyeCandidates].reverse().find((item) => currentCandidate([item], item.assetId, birdKey, availableIds)) : nextStage === 5 ? adoptedWholeHome || [...wholeHomeCandidates].reverse().find((item) => currentCandidate([item], item.assetId, wholeHomeKey, availableIds)) : room ? adoptedRoom(room) || [...(room.candidates || [])].reverse().find((item) => currentCandidate([item], item.assetId, roomKey(room), availableIds)) : undefined;
        const asset = candidate ? findAsset(candidate.assetId) : nextStage === 0 ? floorPlan : undefined;
        if (asset) onOpenCanvas(asset);
    };
    const openRefinement = (target: InteriorRefinementTarget, selected?: { sourceId?: string; resultId?: string }) => {
        setRefinementSelection(selected);
        setRefinementTarget(target);
        setError("");
    };
    const openOwner = (owner: InteriorSelectionOwner) => openSection(owner.target.kind === "birdseye" ? 3 : owner.target.kind === "whole-home" ? 5 : 4, owner.target.kind === "room" ? owner.target.roomId : undefined, false);
    const ownerReady = (owner: InteriorSelectionOwner) => {
        if (owner.target.kind === "birdseye") return Boolean(currentCandidate([owner.candidate], owner.candidate.assetId, birdKey, availableIds));
        if (owner.target.kind === "whole-home") return Boolean(canGenerateWholeHome && currentCandidate([owner.candidate], owner.candidate.assetId, wholeHomeKey, availableIds));
        const room = rooms.find((item) => owner.target.kind === "room" && item.id === owner.target.roomId);
        return Boolean(room && roomReady(room) && currentCandidate([owner.candidate], owner.candidate.assetId, roomKey(room), availableIds));
    };
    const ownerAdopted = (owner: InteriorSelectionOwner) => ownerReady(owner) && (owner.target.kind === "birdseye" ? birdseyeAssetId === owner.candidate.assetId : owner.target.kind === "whole-home" ? wholeHomeAssetId === owner.candidate.assetId : rooms.some((room) => owner.target.kind === "room" && room.id === owner.target.roomId && room.resultAssetId === owner.candidate.assetId));
    const adoptOwner = (owner: InteriorSelectionOwner) => {
        if (owner.target.kind === "birdseye") adoptBird(owner.candidate);
        else if (owner.target.kind === "whole-home") adoptWholeHome(owner.candidate);
        else {
            const room = rooms.find((item) => owner.target.kind === "room" && item.id === owner.target.roomId);
            if (room) adoptRoom(room, owner.candidate);
        }
    };
    const updateRoom = (patch: Partial<Room>) => {
        if (activeRoom) setRooms((items) => items.map((room) => room.id === activeRoom.id ? { ...room, ...patch, ...(patch.name !== undefined || patch.type !== undefined ? { layoutAnalysis: undefined, ...(room.furniturePlanSource === "manual" ? {} : { furniturePlan: undefined, furniturePlanSource: undefined }) } : {}) } : room));
    };
    const saveRoomLocation = (roomId: string, location: RoomLocation, camera?: RoomCamera) => {
        setRooms((items) => items.map((room) => {
            if (room.id !== roomId) return room;
            const linked = cadBoundariesRef.current.has(roomId);
            const locationChanged = !linked && JSON.stringify(room.location) !== JSON.stringify(location);
            const cameraChanged = JSON.stringify(room.camera) !== JSON.stringify(camera);
            if (!locationChanged && !cameraChanged) return room;
            return {
                ...room, location: linked ? room.location : location, camera, resultAssetId: undefined, layoutAnalysis: undefined,
                ...(locationChanged && room.furniturePlanSource !== "manual" ? { furniturePlan: undefined, furniturePlanSource: undefined } : {}),
            };
        }));
        setLocationEditor(undefined);
        if (stage !== 4 || activeRoomId !== roomId) openSection(4, roomId, false);
        else setRoomGenerationPreview(undefined);
    };
    const savePlanLayout = (layout: FloorPlanLayout, changes: RoomGeometryChange[]) => {
        if (!isCurrentWorkflowProject() || layout.floorPlanId !== workflowStateRef.current.floorPlanId) return false;
        if (changes.length) {
            const byRoom = new Map(changes.map((change) => [change.roomId, change]));
            const source = roomsRef.current;
            const matches = changes.every(({ roomId, before }) => {
                const room = source.find(({ id }) => id === roomId);
                return !cadBoundariesRef.current.has(roomId) && room && room.location === before.location && room.camera === before.camera
                    && room.layoutAnalysis === before.layoutAnalysis && room.furniturePlan === before.furniturePlan
                    && room.furniturePlanSource === before.furniturePlanSource && room.resultAssetId === before.resultAssetId;
            });
            if (!matches) return false;
            setRooms((items) => items.map((room) => {
                const change = byRoom.get(room.id);
                return change ? { ...room, ...change.after } : room;
            }));
            setRoomGenerationPreview(undefined);
        }
        setFloorPlanLayouts((items) => [...items.filter((item) => item.floorPlanId !== layout.floorPlanId), layout]);
        return true;
    };
    const updateRoomReferenceAssetIds = (roomId: string, ids: string[]) => {
        const nextIds = [...new Set(ids)];
        setRooms((items) => items.map((room) => room.id === roomId ? {
            ...room,
            referenceAssetIds: nextIds,
            furniturePlan: room.furniturePlan?.map((item) => {
                if (!item.reference || nextIds.includes(item.reference.assetId)) return item;
                const { reference, ...layout } = item;
                return layout;
            }),
            furnitureReferences: room.furnitureReferences?.filter((item) => nextIds.includes(item.assetId)),
        } : room));
    };
    const bindRoomFurnitureReference = (roomId: string, index: number, value: string) => {
        const asset = value === "auto" || value === "none" ? undefined : findAsset(value);
        if (value !== "auto" && value !== "none" && (!asset || value === floorPlanId)) return;
        const reference = asset ? { assetId: asset.assetId } : value === "none" ? null : undefined;
        setRooms((items) => items.map((room) => room.id === roomId && room.furniturePlan ? {
            ...room,
            referenceAssetIds: asset && !room.referenceAssetIds.includes(asset.assetId) ? [...room.referenceAssetIds, asset.assetId] : room.referenceAssetIds,
            furniturePlan: room.furniturePlan.map((item, itemIndex) => itemIndex === index ? { ...item, reference } : item),
        } : room));
    };
    const addRoomReferenceAssetId = (roomId: string, assetId: string) => {
        setRooms((items) => items.map((room) => room.id === roomId && !room.referenceAssetIds.includes(assetId)
            ? { ...room, referenceAssetIds: [...room.referenceAssetIds, assetId] }
            : room));
    };
    const importFurnitureItem = async (item: FurnitureCatalogItem, signal: AbortSignal) => {
        assertCurrentWorkflowProject(signal);
        const existing = roomsRef.current.flatMap((room) => [
            ...(room.furnitureReferences || []),
            ...(room.candidates || []).flatMap((candidate) => [
                ...(candidate.designVariant?.furniture || []),
                ...(candidate.furnitureMatches || []).flatMap(({ reference }) => reference?.catalogId ? [reference] : []),
            ]),
        ]).find((reference) => reference.catalogId === item.id && findAsset(reference.assetId));
        const planProduct = workflowStateRef.current.floorPlanLayouts?.flatMap(({ entities }) => entities.flatMap((entity) =>
            entity.kind === "furniture" && entity.product?.catalogId === item.id ? [entity.product] : []))
            .find(({ assetId }) => findAsset(assetId));
        const existingAssetId = existing?.assetId ?? planProduct?.assetId;
        let asset = existingAssetId ? findAsset(existingAssetId) : importedFurnitureRef.current.get(item.id);
        if (!asset || !findAsset(asset.assetId)) {
            const blob = await furnitureCatalog.readImage(item, signal);
            assertCurrentWorkflowProject(signal);
            const extension = blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : "jpg";
            asset = await importImage(projectId, new File([blob], `${item.id}-${item.name}.${extension}`, { type: blob.type || "image/jpeg" }), signal);
            assertCurrentWorkflowProject(signal);
            if (asset.projectId !== projectId) throw new Error("家具图片不属于当前项目，未关联方案。");
            if (!imageAssetsRef.current.some((current) => current.assetId === asset!.assetId)) pendingAssetsRef.current.set(asset.assetId, asset);
            importedFurnitureRef.current.set(item.id, asset);
        }
        const reference: InteriorFurnitureReference = {
            catalogId: item.id, assetId: asset.assetId, name: item.name, type: item.type, group: item.group, variant: item.variant,
            ...(item.shape ? { shape: item.shape } : {}),
            ...(item.styleTags?.length ? { style_tags: item.styleTags } : {}), ...(item.materialTags?.length ? { material_tags: item.materialTags } : {}),
            ...(item.colorTags?.length ? { color_tags: item.colorTags } : {}), ...(item.roomTags?.length ? { room_tags: item.roomTags } : {}),
            ...(item.functionTags?.length ? { function_tags: item.functionTags } : {}), ...(item.visualDescription ? { visual_description: item.visualDescription } : {}),
            ...(item.widthM ? { width_m: item.widthM } : {}), ...(item.depthM ? { depth_m: item.depthM } : {}),
            ...(item.heightM ? { height_m: item.heightM } : {}), ...(item.diameterM ? { diameter_m: item.diameterM } : {}),
        };
        return { asset, reference };
    };
    const addFurnitureReference = async (room: Room, item: FurnitureCatalogItem) => {
        if (busy || room.furnitureReferences?.some((reference) => reference.catalogId === item.id)) return false;
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true); setError("");
        try {
            const { asset, reference: furnitureReference } = await importFurnitureItem(item, controller.signal);
            if (!roomsRef.current.some((current) => current.id === room.id)) throw new Error("目标房间已移除，图片已导入项目素材库。");
            setRooms((items) => items.map((current) => current.id === room.id ? {
                ...current,
                referenceAssetIds: current.referenceAssetIds.includes(asset.assetId) ? current.referenceAssetIds : [...current.referenceAssetIds, asset.assetId],
                furnitureReferences: [...(current.furnitureReferences || []), furnitureReference],
            } : current));
            return true;
        } catch (cause) {
            if (!controller.signal.aborted && isCurrentWorkflowProject()) setError(cause instanceof Error ? cause.message : `家具“${item.name}”加入失败。`);
            return false;
        } finally {
            if (controllerRef.current === controller) { controllerRef.current = null; setBusy(false); }
        }
    };
    const addRoom = () => {
        const room = createDefaultRoom(`房间 ${rooms.length + 1}`, "卧室");
        setRooms((items) => [...items, room]);
        openSection(4, room.id);
    };
    const navigationItem = (label: string, detail: string, selected: boolean, onClick: () => void, key?: string) => <button key={key} type="button" className="canvas-project-nav-item flex w-full items-center justify-between gap-2 rounded px-2.5 py-2 text-left text-[13px] transition hover:bg-black/5 dark:hover:bg-white/10" data-selected={selected} style={{ background: selected ? theme.toolbar.activeBg : undefined }} aria-pressed={selected} onClick={onClick}><span className="min-w-0 truncate font-medium">{label}</span><span className="shrink-0 text-[11px]" style={{ color: theme.node.muted }}>{detail}</span></button>;
    const leftPanel = <>
        <div className="canvas-workflow-tabs flex shrink-0 gap-4 border-b px-3" style={{ borderColor: theme.toolbar.border }}>{([['project', '项目'], ['assets', '素材']] as const).map(([value, label]) => <button key={value} type="button" className="relative h-9 text-[13px] font-medium" style={{ color: leftTab === value ? theme.node.text : theme.node.muted }} aria-pressed={leftTab === value} onClick={() => setLeftTab(value)}>{label}{leftTab === value ? <span className="absolute inset-x-0 bottom-0 h-0.5" style={{ background: theme.node.activeStroke }} /> : null}</button>)}</div>
        {leftTab === "assets" ? assetPanel : <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
            <div className="px-2.5 pb-2 pt-1"><h1 className="truncate text-[13px] font-semibold" title={projectTitle}>{projectTitle}</h1><p className="mt-0.5 text-[11px]" style={{ color: theme.node.muted }}>{workingCopyName || "当前工作稿"}</p></div>
            {navigationItem("户型与全屋要求", floorPlan ? "已选户型" : "待设置", !showingBird && !showingWholeHome && !activeRoom, () => openSection(0))}
            <div className="mb-1 mt-3 flex items-center justify-between px-2.5"><h2 className="text-[11px] font-medium" style={{ color: theme.node.muted }}>房间 · {rooms.filter((room) => adoptedRoom(room)).length}/{rooms.length} 已采用</h2><Button type="text" size="small" disabled={!ready || busy} icon={<Plus className="size-3.5" />} aria-label="添加房间" onClick={addRoom} /></div>
            {rooms.map((room) => navigationItem(room.name || "未命名房间", roomStatus(room), activeRoom?.id === room.id, () => openSection(4, room.id), room.id))}
            {navigationItem("全屋鸟瞰汇总", adoptedWholeHome ? "已采用" : wholeHomeCandidates.length ? `${wholeHomeCandidates.length} 个候选` : canGenerateWholeHome ? "可生成" : "待完成房间", showingWholeHome, () => openSection(5))}
            {!rooms.length ? <p className="px-3 py-2 text-xs" style={{ color: theme.node.muted }}>添加房间，分别推敲设计方案。</p> : null}
            <Button type="text" size="small" className="mt-3 w-full !justify-start" disabled={!ready} icon={<FileText className="size-3.5" />} onClick={() => setDocumentOpen(true)}>设计文档</Button>
        </div>}
    </>;
    const notices = <>
        {!ready ? <Alert type={error ? "error" : "info"} showIcon message={error || "正在读取本地设计工作稿…"} /> : null}
        {ready && error ? <Alert type="error" showIcon
            message={roomDetection ? "户型房间识别失败" : roomLayoutError ? "房间布局识别失败" : furnitureMatching ? "家具参考图匹配失败"
                : errorKind === "roomInput" ? "准备房间生图输入失败" : errorKind === "roomGateway" ? "房间生图请求未完成"
                : errorKind === "roomSave" ? "网关已返回结果，保存房间候选失败" : error}
            description={roomDetection ? <div>
                <p>{error}</p>
                <p className="mt-1">也可在房间面板手动设置范围和拍摄方向。</p>
                <Button className="mt-1" type="text" size="small" disabled={busy || !floorPlan} onClick={() => void detectRooms()}>重试房间识别</Button>
            </div> : roomLayoutError ? <p className="break-words">{error}</p> : furnitureMatching ? <div className="break-words">
                <p>{error}</p>
                <p className="mt-1">可在房间侧栏直接使用已选参考图生图。在「房间设置」中可指定图片对应的家具。</p>
            </div> : errorKind === "roomGateway" ? <><p>{error}</p><p>{imageGatewayStatus}</p></>
                : errorKind === "roomSave" && resultUrl ? <><p>{error}</p><a href={resultUrl} target="_blank" rel="noopener noreferrer">打开本次返回的成图</a></>
                : errorKind ? error : imageGatewayStatus}
            action={errorKind && errorKind !== "roomGateway" ? undefined : <Button type="text" size="small" onClick={onCheckImageGateway}>{imageGatewayReady ? "重新检查" : "检查生图网关"}</Button>}
            closable onClose={() => setError("")} /> : null}
        {saveFailed ? <Alert type="error" showIcon message="当前工作稿尚未保存" description="请检查浏览器存储空间，重试成功前不要关闭页面。" action={<Button type="text" disabled={busy} onClick={() => void retryWorkflowSave()}>重试保存</Button>} /> : null}
        {pendingRefinement ? <Alert type="info" message="有待归入的精修结果" action={<div className="flex flex-wrap"><Button type="text" size="small" disabled={busy} onClick={() => openRefinement(pendingRefinement.target, { sourceId: pendingRefinement.sourceAssetId, resultId: selectedImage && !excludedRefinements.has(selectedImage.assetId) ? selectedImage.assetId : undefined })}>选择结果</Button><Button type="text" size="small" disabled={busy} onClick={() => setPendingRefinement(undefined)}>结束精修</Button></div>} /> : null}
        {busy ? <p className="text-xs" role="status">{workingDetail || "正在处理，请稍候…"}</p> : null}
    </>;
    const updateImageSetting = (key: "quality" | "size" | "count" | "background", value: string) => setImageSettings((current) => ({ ...current, [key]: value }));
    const generationSettings = () => <div className="mt-4 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
        <div className="mb-2 flex items-center justify-between gap-2"><span className="text-[11px] font-medium">生图设置</span><CanvasModelPicker preferences={interiorGenerationPreferences} value={imageConfig.model} capability="image" onChange={(model) => setImageSettings((current) => ({ ...current, model }))} onMissingConfig={() => setError("当前没有可用的图片模型，请检查本地生图网关配置。")} className="h-7 min-w-0 max-w-[190px] rounded-md px-2 text-[11px]" /></div>
        <ImageSettingsPanel config={imageConfig} onConfigChange={updateImageSetting} theme={theme} showTitle={false} className="w-full space-y-3 px-0 py-0" maxCount={15} quickCount={4} />
    </div>;
    const projectSettings = <>
        <h2 className="text-[13px] font-semibold">户型与全屋要求</h2>
        <div className="mt-3 flex items-center gap-2.5">
            {floorPlan ? <button type="button" className="canvas-floor-plan-thumb shrink-0" onClick={() => onOpenCanvas(floorPlan)} aria-label="在画布中选择户型图"><img src={floorPlan.url} alt={floorPlan.name} /></button> : <div className="canvas-floor-plan-thumb canvas-floor-plan-thumb--empty shrink-0">{floorPlanId ? "图片不可用" : "未选择户型"}</div>}
            <label className="min-w-0 flex-1 text-[11px] font-medium">户型图片<Select size="small" className="mt-1.5 w-full" aria-label="户型图片" value={floorPlanId || undefined} options={imageAssets.map((asset) => ({ value: asset.assetId, label: asset.name }))} disabled={busy} onChange={(id) => selectFloorPlan(id)} placeholder="选择户型图片" /></label>
        </div>
        {activeCadVariant ? <div className="mt-2">
            <p className="truncate text-[11px]" title={activeCadVariant.name} style={{ color: theme.node.muted }}>CAD 户型版次 · {activeCadVariant.name}</p>
            {canAdoptCadCrop ? <Button type="text" size="small" disabled={busy} icon={<Layers className="size-3.5" />} onClick={() => void handleAdoptProjectCadFloorPlan()}>{canRestoreCadWorkspace ? "采用 CAD 户型并恢复房间与机位" : "采用 CAD 户型"}</Button> : null}
        </div> : null}
        <div className="mt-2 flex flex-wrap items-center gap-1 border-b pb-2" style={{ borderColor: theme.toolbar.border }}><Button type="text" size="small" disabled={busy} icon={<Upload className="size-3.5" />} onClick={onUpload}>上传户型</Button><Button type="text" size="small" disabled={busy} icon={<MapIcon className="size-3.5" />} onClick={() => setCadOpen(true)}>{cadPlan ? "打开 CAD" : "导入 CAD"}</Button><Button type="text" size="small" disabled={busy || !floorPlan} icon={<Sparkles className="size-3.5" />} onClick={() => void detectRooms()}>AI 识别房间</Button></div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
            <Button type="text" size="small" disabled={!ready} icon={<Layers className="size-3.5" />}
                onClick={(event) => onOpenCad(event.currentTarget)}>CAD 平面编辑</Button>
            <Button type="text" size="small" disabled={busy || !floorPlan} onClick={() => setPlanEditor({})}>2D 平面布置</Button>
        </div>
        <label className="mt-3 block text-[11px] font-medium">全屋设计方向<Input.TextArea className="mt-1.5" aria-label="全屋设计方向" disabled={busy} value={style} autoSize={{ minRows: 2, maxRows: 5 }} placeholder="风格、材质、色彩与全屋要求" onChange={(event) => setStyle(event.target.value)} /></label>
        <InteriorReferenceImages key={`references-${projectId}`} label="全屋参考素材" theme={theme} assets={imageAssets} excludedIds={excludedRefinements} value={referenceAssetIds} disabled={busy} onChange={setReferenceAssetIds} onUpload={onUpload} />
        {generationSettings()}
        <div className="mt-4 space-y-2 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
            <p className="text-[11px]" style={{ color: theme.node.muted }}>{!floorPlan ? "请先选择户型图。" : !style.trim() ? "请先填写全屋设计方向。" : "先生成一张全屋概念草案，用来确定整体风格和空间关系；它不锁定家具布局。"}</p>
            <Button type="primary" block disabled={busy || !imageGeneration || !floorPlan || !style.trim()} icon={<Sparkles className="size-4" />} onClick={() => void generateBirdseye()}>生成全屋概念草案</Button>
        </div>
        <div className="mt-3 flex flex-wrap gap-1 border-t pt-3" style={{ borderColor: theme.toolbar.border }}>
            <Button type="text" size="small" disabled={busy || !readyProjectId} onClick={() => void onExportProjectBackup(workflowStateRef.current)}>导出项目备份</Button>
            <Button type="text" size="small" disabled={busy || !readyProjectId} onClick={() => backupInputRef.current?.click()}>导入项目备份</Button>
        </div>
    </>;
    const roomSettings = activeRoom ? <>
        <div className="flex items-center justify-between gap-2"><h2 className="text-[13px] font-semibold">房间设计</h2><Popconfirm title={`删除“${activeRoom.name || "未命名房间"}”？`} description="移除房间及其候选记录，保留画布图片和历史方案记录。" okText="删除房间" cancelText="取消" onConfirm={() => { setRooms((items) => items.filter((room) => room.id !== activeRoom.id)); openSection(0); }}><Button type="text" size="small" danger disabled={busy} icon={<Trash2 className="size-3.5" />} aria-label="删除当前房间" /></Popconfirm></div>
        <div className="mt-2 flex flex-wrap items-center gap-1">
            <Button type="text" size="small" disabled={busy || !floorPlan} icon={<MapPin className="size-3.5" />} onClick={() => openLocationEditor(activeRoom.id)}>房间范围和拍摄方向</Button>
            <Button type="text" size="small" title="打开 2D 平面编辑器" disabled={busy || !floorPlan} icon={<Layers className="size-3.5" />} onClick={() => setPlanEditor({ roomId: activeRoom.id })}>2D 平面布置</Button>
        </div>
        {cadBoundaries.has(activeRoom.id) ? <p className="text-xs" style={{ color: theme.node.muted }}>正在使用 CAD 房间边界。</p> : null}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1">
            <label htmlFor="room-design-prompt" className="text-[11px] font-medium">生图提示词</label>
            <Button type="text" size="small" title="重新读取户型并更新家具布局。仅更换参考图时可直接核对生图输入。" disabled={busy || !roomReady(activeRoom)} onClick={() => void identifyRoomPrompt(activeRoom)}>{activeRoom.layoutAnalysis ? "重新识别布局" : "AI 识别布局"}</Button>
        </div>
        <Input.TextArea
            id="room-design-prompt"
            className="mt-1"
            disabled={busy}
            value={activeRoom.designPrompt ?? roomDesignPromptDraft(activeRoom)}
            autoSize={{ minRows: 4, maxRows: 8 }}
            placeholder="AI 识别后会填入空间和家具布局，也可直接填写设计要求"
            onChange={(event) => updateRoom({ designPrompt: event.target.value })}
        />
        {activeRoom.designPrompt !== undefined && activeRoom.furniturePlan ? <Button type="text" size="small" disabled={busy} onClick={() => updateRoom({ designPrompt: undefined })}>使用 AI 识别稿</Button> : null}
        <InteriorReferenceImages key={`references-${projectId}-${activeRoom.id}`} label="家具参考图" theme={theme} assets={imageAssets} excludedIds={excludedRefinements} value={activeRoom.referenceAssetIds} disabled={busy} onChange={(value) => updateRoomReferenceAssetIds(activeRoom.id, value)} onUpload={onUpload} />
        <CanvasFurnitureLibrary theme={theme} catalog={furnitureCatalog} disabled={busy} selectedIds={(activeRoom.furnitureReferences || []).map((item) => item.catalogId)} destinationLabel="当前房间" onAdd={(item) => addFurnitureReference(activeRoom, item)} />
        <details key={activeRoom.id} className="mt-3 border-t pt-2 text-[11px]" style={{ borderColor: theme.toolbar.border }}>
            <summary className="cursor-pointer">房间设置</summary>
            {!activeRoomPlanOnly ? <Checkbox className="mt-2" disabled={busy} checked={activeRoom.useAiFurnitureMatching === true}
                onChange={(event) => updateRoom({ useAiFurnitureMatching: event.target.checked })}>手动生图时用 AI 匹配家具并从家具库补图</Checkbox> : null}
            <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="min-w-0">房间名称<Input size="small" className="mt-1" disabled={busy} value={activeRoom.name} onChange={(event) => updateRoom({ name: event.target.value })} /></label>
                <label className="min-w-0">房间类型<Select size="small" aria-label="房间类型" className="mt-1 w-full" value={activeRoom.type} disabled={busy} options={["客厅", "卧室", "餐厨", "书房", "卫生间", "阳台", "玄关", "其他"].map((value) => ({ value, label: value }))} onChange={(value) => updateRoom({ type: value })} /></label>
            </div>
            {activeRoom.furniturePlan?.some((item) => item.category.trim()) && (roomFurnitureOptions.length || visibleFurnitureMatches?.some((item) => item.reference)) ? <div className="mt-3 space-y-1">
                <p className="font-medium">家具参考图绑定</p>
                {activeRoom.furniturePlan.map((item, index) => {
                    const match = visibleFurnitureMatches?.[index]?.reference;
                    const supplement = match?.source === "catalog" && findAsset(match.assetId) && !activeRoom.referenceAssetIds.includes(match.assetId) ? match : undefined;
                    return item.category.trim() ? <label key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-2">
                    <span className="min-w-0 break-words" title={item.relativePosition}>{item.category}</span>
                    <Select
                        size="small"
                        aria-label={`${item.category}参考图 ${index + 1}`}
                        disabled={busy}
                        value={item.reference === null ? "none" : item.reference?.assetId ?? "auto"}
                        options={[
                            { value: "auto", label: activeRoom.useAiFurnitureMatching ? "自动匹配" : "按品类匹配" },
                            { value: "none", label: "不用商品图" },
                            ...roomFurnitureOptions,
                            ...(supplement ? [{ value: supplement.assetId, label: `家具库补图 · ${supplement.name}` }] : []),
                        ]}
                        onChange={(value) => bindRoomFurnitureReference(activeRoom.id, index, value)}
                    />
                    </label> : null;
                })}
            </div> : null}
        </details>
        {generationSettings()}
    </> : null;
    const candidateControls = selectedTarget ? <div className="mt-5 space-y-3">
        {selectedAdopted && findAsset(selectedAdopted.assetId) ? <div><p className="mb-2 text-xs" style={{ color: theme.node.muted }}>当前采用</p><button type="button" className="block w-full" aria-label={`在画布中选择${selectedTitle}采用图`} onClick={() => onOpenCanvas(findAsset(selectedAdopted.assetId)!)}><img src={findAsset(selectedAdopted.assetId)!.url} alt={`${selectedTitle}采用图`} className="max-h-40 w-full object-contain" /></button></div> : null}
        {showingBird ? <>
            <p className="text-xs" style={{ color: theme.node.muted }}>{!floorPlan ? "请先选择户型图。" : !style.trim() ? "请先填写全屋设计方向。" : "生成全屋概念草案，用于确认整体风格和空间关系。"}</p>
            <Button type="primary" block disabled={busy || !imageGeneration || !floorPlan || !style.trim()} icon={<Sparkles className="size-4" />} onClick={() => void generateBirdseye()}>生成全屋概念草案</Button>
            {generationSettings()}
        </> : showingWholeHome ? <>
            <div className="space-y-1 text-xs" style={{ color: theme.node.muted }}>
                {!floorPlan ? <p>请先选择户型图。</p> : !rooms.length ? <p>请先添加房间。</p> : canGenerateWholeHome ? <p>使用已采用的房间效果图生成全屋鸟瞰汇总。</p> : <>
                    {rooms.filter((room) => !["已采用", "候选待采用"].includes(roomStatus(room))).map((room) => <p key={room.id}>{room.name || "未命名房间"} · 缺少有效效果图</p>)}
                    {rooms.filter((room) => roomStatus(room) === "候选待采用").map((room) => <p key={room.id}>{room.name || "未命名房间"} · 候选待采用</p>)}
                </>}
            </div>
            <Button type="primary" block disabled={busy || !imageGeneration || !canGenerateWholeHome} icon={<Sparkles className="size-4" />} onClick={() => void generateWholeHome()}>生成全屋鸟瞰汇总</Button>
            {generationSettings()}
        </> : activeRoom ? <div className="space-y-2">
            <Checkbox className="block" disabled={busy} checked={activeRoomPlanOnly}
                onChange={(event) => updateRoom({ usePlanOnlyGeneration: event.target.checked })}>仅用平面图和数据</Checkbox>
            {activeRoomPlanOnly ? <p className="text-xs" style={{ color: theme.node.muted }}>本次只提交平面图、机位和文字。已选商品图和透视底稿暂不参与。</p> : null}
            {hasRoomLayout || activeRoom.useFloorPlanLayout ? <Checkbox className="block" disabled={busy || !hasRoomLayout && !activeRoom.useFloorPlanLayout}
                checked={Boolean(activeRoom.useFloorPlanLayout)} onChange={(event) => updateRoom({ useFloorPlanLayout: event.target.checked })}>使用 2D 平面布置生图</Checkbox> : null}
            {activeRoom.useFloorPlanLayout && !hasRoomLayout ? <p className="text-xs" style={{ color: theme.node.muted }}>当前房间没有可用的平面布置，请打开编辑器补充布局。</p> : null}
            {!activeRoomPlanOnly && !activeRoom.useFloorPlanLayout ? <Checkbox disabled={busy} checked={activeRoom.usePerspectiveDraft !== false} onChange={(event) => updateRoom({ usePerspectiveDraft: event.target.checked })}>使用透视底稿</Checkbox> : null}
            {activeRoomCadRevision ? <p className="text-xs" style={{ color: theme.node.muted }}>当前户型已配准，可在「核对生图输入」中查看实际提交的 CAD 数据。</p> : null}
            {activeRoomPlanOnly && !activeRoom.useFloorPlanLayout && projectCadDrawing && !activeRoomCadRevision
                ? <div className="text-xs" style={{ color: theme.node.muted }}>
                    <p>{canAdoptCadCrop ? "CAD 圈选已保存，当前房间仍在旧底图上。采用后按新底图设置房间范围与机位。" : "当前户型缺少 CAD 配准。可在 CAD 平面编辑中配准当前户型。"}</p>
                    {canAdoptCadCrop ? <Button type="text" size="small" disabled={busy} onClick={() => void handleAdoptProjectCadFloorPlan()}>采用已圈选 CAD 户型</Button>
                        : <Button type="text" size="small" disabled={busy} onClick={(event) => onOpenCad(event.currentTarget)}>打开 CAD 平面编辑</Button>}
                </div> : null}
            <Button type="primary" block disabled={!canReviewRoomInput || !imageGeneration} icon={<Sparkles className="size-4" />} onClick={() => void generateRoom(activeRoom)}>生成房间效果图 · {imageCount} 张</Button>
            <div className="flex justify-end"><Button type="text" size="small" icon={<Eye className="size-3.5" />} disabled={!canReviewRoomInput} onClick={() => void generateRoom(activeRoom, false, undefined, { previewOnly: true })}>核对生图输入</Button></div>
        </div> : null}
        {!imageGeneration ? <p className="text-xs" style={{ color: theme.node.muted }}>尚未配置图片生成服务。</p> : null}
        <div className="flex flex-wrap"><Button type="text" disabled={!selectedCandidates.length} onClick={() => setCandidatesOpen(true)}>查看 / 对比候选（{selectedCandidates.length}）</Button><Button type="text" disabled={busy || !selectedCandidates.some((candidate) => currentCandidate([candidate], candidate.assetId, selectedKey, availableIds))} onClick={() => openRefinement(selectedTarget, { resultId: selectedImage && !excludedRefinements.has(selectedImage.assetId) ? selectedImage.assetId : undefined })}>归入画布精修结果</Button></div>
    </div> : null;
    const selectionDetails = selectedImage && selectionContext ? <div className="max-h-[40%] shrink-0 overflow-y-auto border-b px-4 py-3 text-xs" style={{ borderColor: theme.toolbar.border }}>
        <p className="truncate font-medium" title={selectedImage.name}>{selectedImage.name}</p>
        {selectionContext.kind === "floor-plan" ? <><p className="mt-1" style={{ color: theme.node.muted }}>当前项目的户型图</p><Button type="text" size="small" className="mt-2" onClick={() => openSection(0, undefined, false)}>编辑户型与全屋要求</Button></> : null}
        {selectionContext.kind === "design" ? <>
            {selectionContext.owners.length > 1 ? <p className="mt-2" style={{ color: theme.node.muted }}>图片关联多个设计对象，请选择操作对象。</p> : null}
            {selectionContext.owners.map((owner) => <div key={JSON.stringify(owner.target)} className="mt-2">
                <p>{owner.title} · {selectionContext.derived ? "待归入的修改结果" : ownerAdopted(owner) ? "当前已采用" : ownerReady(owner) ? "候选方案" : "历史候选 / 条件待确认"}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                    <Button type="text" size="small" onClick={() => openOwner(owner)}>设计要求</Button>
                    {selectionContext.derived ? <Button type="text" size="small" disabled={busy || !ownerReady(owner)} onClick={() => openRefinement(owner.target, { sourceId: owner.candidate.assetId, resultId: selectedImage.assetId })}>归入候选</Button> : <Button type="text" size="small" disabled={busy || !ownerReady(owner) || ownerAdopted(owner)} onClick={() => adoptOwner(owner)}>{ownerAdopted(owner) ? "已采用" : "采用此图"}</Button>}
                    <Button type="text" size="small" onClick={() => { openOwner(owner); setCandidatesOpen(true); }}>对比候选</Button>
                </div>
                {!ownerReady(owner) ? <p className="mt-1" style={{ color: theme.node.muted }}>核对当前户型和房间条件后再采用或归入。</p> : null}
            </div>)}
        </> : null}
        {selectionContext.kind === "reference" ? <><p className="mt-2" style={{ color: theme.node.muted }}>家具参考图</p><div className="mt-1 flex flex-wrap">{selectionContext.roomIds.map((id) => <Button key={id} type="text" size="small" onClick={() => openSection(4, id, false)}>{rooms.find((room) => room.id === id)?.name || "未命名房间"}的要求</Button>)}</div></> : null}
        {selectionContext.kind === "asset" ? <>
            <p className="mt-2" style={{ color: theme.node.muted }}>普通图片，尚未归入设计候选</p>
            <div className="mt-1 flex flex-wrap gap-1">
                {activeRoom ? <Button type="text" size="small" disabled={busy || activeRoom.referenceAssetIds.includes(selectedImage.assetId)} onClick={() => addRoomReferenceAssetId(activeRoom.id, selectedImage.assetId)}>作为{activeRoom.name || "当前房间"}的家具参考</Button> : null}
                {selectedTarget && selectedCandidates.length ? <Button type="text" size="small" disabled={busy} onClick={() => openRefinement(selectedTarget, { resultId: selectedImage.assetId })}>作为{selectedTitle}精修结果…</Button> : null}
            </div>
        </> : null}
    </div> : null;
    const rightPanel = <>
        <div className="canvas-workflow-tabs flex shrink-0 gap-4 border-b px-3" style={{ borderColor: theme.toolbar.border }}>{([['project', '项目设计'], ['object', '对象属性'], ['assistant', 'AI 助手']] as const).map(([value, label]) => <button key={value} type="button" className="relative h-9 text-[13px] font-medium" style={{ color: inspector === value ? theme.node.text : theme.node.muted }} aria-pressed={inspector === value} onClick={() => setInspector(value)}>{label}{inspector === value ? <span className="absolute inset-x-0 bottom-0 h-0.5" style={{ background: theme.node.activeStroke }} /> : null}</button>)}</div>
        <div className="shrink-0 space-y-2 px-4 pt-3">{notices}</div>
        {inspector === "project" && ready ? <div className="canvas-workflow-panel min-h-0 flex-1 overflow-y-auto px-3 py-3">{showingBird ? <><h2 className="text-[13px] font-semibold">全屋概念草案</h2><p className="mt-1 text-[11px]" style={{ color: theme.node.muted }}>{style || "尚未填写设计方向"}</p><p className="mt-2 text-[11px]" style={{ color: theme.node.muted }}>这是用于确定整体风格和空间关系的可选概念图，不代表精确家具布局。</p><Button type="text" size="small" className="mt-1" onClick={() => openSection(0)}>编辑户型与全屋要求</Button></> : showingWholeHome ? <><h2 className="text-[13px] font-semibold">全屋鸟瞰汇总</h2><p className="mt-1 text-[11px]" style={{ color: theme.node.muted }}>房间效果图是主要设计结果，户型图用于参考空间关系；汇总图用于展示，不作为施工图或精确家具布局依据。</p><Button type="text" size="small" className="mt-1" onClick={() => openSection(0)}>编辑户型与全屋要求</Button></> : activeRoom ? roomSettings : projectSettings}{candidateControls}</div> : null}
        {inspector === "object" && ready ? selectionDetails : null}
        {ready ? <div className={`min-h-0 flex-1 ${inspector === "assistant" ? "flex" : "hidden"}`}><InteriorDesignAssistant key={projectId} theme={theme} projectId={projectId} ready={ready} imageCount={assistantVisualAssets.length} contextLabel={`${stage === 3 ? "全屋概念草案" : stage === 4 ? `房间设计 · ${assistantCurrentRoom?.name || "未选择房间"}` : stage === 5 ? "全屋鸟瞰汇总" : "户型与全屋要求"}${assistantCurrentRoom ? ` · ${isRoomLocationValid(assistantCurrentRoom.location, floorPlanId) ? assistantCurrentRoom.location.origin === "ai" ? "AI 定位" : "已定位" : "待设置位置"}` : ""}`} savedMaterials={assistantMaterials} onMaterialsChange={saveAssistantMaterials} onSend={sendAssistantMessage} onApplyToolCall={applyAssistantToolCall} /></div> : null}
        <div ref={onInspectorContainer} className={`min-h-0 flex-1 flex-col ${inspector === "object" && ready ? "flex" : "hidden"}`} />
    </>;
    return <>
        <input ref={backupInputRef} type="file" accept=".json,application/json" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void onImportProjectBackup(file); }} />
        <CanvasWorkbenchLayout theme={theme} headerStart={headerStart} headerEnd={<>{headerEnd}<Button type="text" size="small" disabled={!ready} icon={<ClipboardList className="size-3.5" />} onClick={() => setHistoryOpen(true)}>任务与版本</Button></>} leftPanel={leftPanel} rightPanel={rightPanel} leftPanelWidth={248} rightPanelWidth={304} defaultRightCollapsed={false} rightPanelRequest={rightPanelRequest}>
            {children}
            {floorPlan?.kind === "IMAGE" ? <FloorPlanPreview frame={perspectiveFrame} key={floorPlan.assetId} floorPlan={floorPlan} annotations={floorPlanAnnotations} activeRoomId={assistantCurrentRoom?.id} camera={previewCamera} theme={theme} busy={busy} getCamera={getPreviewCamera} onEditRoom={openLocationEditor} /> : null}
        </CanvasWorkbenchLayout>
        <Modal className="canvas-demo-modal canvas-overlay-modal" open={historyOpen} title={<span className="canvas-demo-modal__title"><ClipboardList className="size-4" />生成任务与版本记录</span>} footer={null} width="min(640px, 94vw)" onCancel={() => setHistoryOpen(false)}><div className="canvas-demo-history flex max-h-[70vh] flex-col overflow-y-auto">{historyPanel}</div></Modal>
        <Modal className="canvas-demo-modal canvas-overlay-modal" open={cadOpen} title={<span className="canvas-demo-modal__title"><MapIcon className="size-4" />户型线稿与房间边界</span>} footer={null} width="min(960px, 94vw)" onCancel={() => setCadOpen(false)} closable={!busy} maskClosable={!busy} keyboard={!busy}>
            <DxfFloorPlanPanel key={projectId} theme={theme} plan={cadPlan} onChange={changeCadPlan} busy={busy} onAdopt={adoptCadFloorPlan} adoptedLayer={selectedCadReference?.planId === cadPlan?.id ? selectedCadReference?.layer || "" : undefined} addedCandidateIds={cadPlan ? rooms.flatMap((room) => room.cadSource?.planId === cadPlan.id && room.cadSource.candidateId ? [room.cadSource.candidateId] : []) : []} onAddRoom={addCadRoom} />
        </Modal>
        <Modal className="canvas-demo-modal canvas-overlay-modal" open={candidatesOpen && Boolean(selectedTarget)} title={<span className="canvas-demo-modal__title"><Sparkles className="size-4" />{selectedTitle} · 候选方案</span>} footer={null} width="min(960px, 94vw)" onCancel={() => setCandidatesOpen(false)}>
            <InteriorCandidateList key={selectedTarget.kind === "birdseye" ? "birdseye" : selectedTarget.kind === "whole-home" ? "whole-home" : activeRoom?.id} candidates={selectedCandidates} assets={imageAssets} inputKey={selectedKey} adoptedId={selectedTarget.kind === "birdseye" ? birdseyeAssetId : selectedTarget.kind === "whole-home" ? wholeHomeAssetId : activeRoom?.resultAssetId} busy={busy} theme={theme} onAdopt={(candidate) => selectedTarget.kind === "birdseye" ? adoptBird(candidate) : selectedTarget.kind === "whole-home" ? adoptWholeHome(candidate) : activeRoom && adoptRoom(activeRoom, candidate)} onRefine={(candidate) => void goRefine(selectedTarget, candidate)} onUnadopt={() => { if (selectedTarget.kind === "birdseye") setBirdseyeAssetId(undefined); else if (selectedTarget.kind === "whole-home") setWholeHomeAssetId(undefined); else updateRoom({ resultAssetId: undefined }); }} removalReason={(id) => candidateRemovalReason(workflowState, id)} onRemove={(id) => removeCandidate(selectedTarget, id)} />
        </Modal>
        {ready && activeRoom && activeRoomPreview ? <Modal
            className="canvas-demo-modal canvas-overlay-modal"
            open
            title={<span className="canvas-demo-modal__title"><Eye className="size-4" />{activeRoom.name} · 核对生图输入</span>}
            width="min(760px, 94vw)"
            onCancel={() => setRoomGenerationPreview(undefined)}
            footer={<div className="flex flex-wrap justify-end gap-2">
                <Button type="text" onClick={() => setRoomGenerationPreview(undefined)}>关闭</Button>
                <Button type="primary" disabled={!canReviewRoomInput || !imageGeneration || Boolean(staleRoomPreview)} onClick={() => {
                    setRoomGenerationPreview(undefined);
                    void generateRoom(activeRoom, false, undefined, { expectedPreview: activeRoomPreview });
                }}>用此输入生图</Button>
            </div>}
        >
            {staleRoomPreview ? <Alert type="warning" showIcon message="房间条件、设置或素材已变化，请重新核对。" /> : null}
            {activeRoomPreview.layoutAnalysisTimedOut ? <Alert type="info" showIcon message="房间布局分析超时，将沿用已有机位。" /> : null}
            {activeRoomPreview.layoutRecognitionNotice ? <Alert type="info" showIcon message={activeRoomPreview.layoutRecognitionNotice} /> : null}
            {activeRoomPreview.matchingWarning ? <Alert type="warning" showIcon message="家具匹配未完成，已沿用可用参考图，可继续生图。" description={activeRoomPreview.matchingWarning} /> : null}
            {activeRoomPreview.cadNotice ? <Alert type="warning" showIcon message={activeRoomPreview.cadRevision ? "部分 CAD 数据未能读取" : "当前请求使用户型图片"}
                description={activeRoomPreview.cadNotice}
                action={!activeRoomPreview.cadRevision && canAdoptCadCrop ? <Button type="text" size="small" disabled={busy} onClick={() => {
                    setRoomGenerationPreview(undefined);
                    void handleAdoptProjectCadFloorPlan();
                }}>采用已圈选 CAD 户型</Button> : undefined} />
                : activeRoomPreview.perspectiveUnavailable ? <Alert type="info" showIcon message={activeRoomPreview.cadFurnitureOnly
                    ? "当前房间仅关联 CAD 家具。将使用 CAD 家具平面和标注户型；关联墙体后可绘制透视底稿。"
                    : activeRoomPreview.cadRevision
                    ? "本次未能绘制透视底稿，将使用 CAD 房间平面和机位图。"
                    : activeRoomPreview.planRevision ? "本次未能绘制透视底稿，将使用编辑后的 2D 平面布置和机位图。"
                        : "本次未能绘制透视底稿，将沿用标注户型和机位图。"} /> : null}
            <p className="mt-2 break-words text-xs" style={{ color: theme.node.muted }}>
                模型 {activeRoomPreview.settings.model || "未选择"} · 尺寸 {activeRoomPreview.settings.size || "默认"} · 质量 {activeRoomPreview.settings.quality || "默认"} · 背景 {activeRoomPreview.settings.background || "默认"} · 张数 {activeRoomPreview.count}
            </p>
            <InteriorGenerationEvidence
                geometryEvidence={activeRoomPreview.geometryEvidence}
                references={activeRoomPreview.references}
                furnitureMatches={activeRoomPreview.furnitureMatches}
                prompt={activeRoomPreview.prompt}
                theme={theme}
            />
            {activeRoomPreview.unmatchedReferences.length ? <section className="mt-4 text-xs" aria-label="未发送的已选家具图">
                <p className="font-medium">未发送的已选家具图</p>
                <ul className="mt-2 space-y-1">
                    {activeRoomPreview.unmatchedReferences.map(({ id, label, url }) => <li key={id} className="flex items-center gap-2">
                        <img src={url} alt="" loading="lazy" className="size-8 shrink-0 rounded object-contain" />
                        <span className="min-w-0 break-words" style={{ color: theme.node.muted }}>{label}</span>
                    </li>)}
                </ul>
            </section> : null}
        </Modal> : null}
        <Modal className="canvas-demo-modal canvas-overlay-modal" open={documentOpen} title={<span className="canvas-demo-modal__title"><FileText className="size-4" />设计文档</span>} footer={null} width="min(1100px, 94vw)" onCancel={() => setDocumentOpen(false)} closable={!busy} maskClosable={!busy} keyboard={!busy}>
            {error ? <Alert className="mt-4" type="error" showIcon message={error} /> : null}
            {missingImages ? <Alert className="mt-4" type="error" message="部分文档图片已不可用，无法完整导出。" /> : null}
            {missingDeliverables.length ? <Alert className="mt-4" type="warning" showIcon message={`当前方案仍有待确认内容：${missingDeliverables.join("、")}`} description="文档可以先保存为阶段草稿，确认采用后会继续补充图片。" /> : null}
            <InteriorDocumentEditor theme={theme} document={documentContent} assets={imageAssets} busy={busy} missingImages={missingImages} imageUpdates={documentImageUpdates} onChange={(next) => { documentDirtyRef.current = true; setDocumentDraft(next); }} onGenerate={() => void generateDocument()} onSave={() => void saveDocumentDraft()} onPrint={() => window.print()} onExport={() => void exportDocument()} onExportDocx={() => void exportDocumentDocx()} />
        </Modal>
        {roomSuggestions.length && floorPlan ? <InteriorRoomDetectionDialog theme={theme} floorPlan={floorPlan} suggestions={roomSuggestions} existingRooms={rooms.map(({ id, name, location }) => ({ id, name, canUpdate: !location || (location.origin === "ai" && location.floorPlanId === floorPlanId) }))} onCancel={() => setRoomSuggestions([])} onConfirm={applyRoomSuggestions} /> : null}
        <style>{`@media print{body{overflow:visible!important}body *{visibility:hidden!important}.ant-modal-root,.ant-modal-wrap,.ant-modal,.ant-modal-content,.ant-modal-body{position:static!important;overflow:visible!important;transform:none!important;max-height:none!important;height:auto!important}#interior-design-document,#interior-design-document *{visibility:visible!important}#interior-design-document{position:absolute!important;inset:0!important;width:100%!important;max-width:none!important;margin:0!important;border:0!important;background:#fff!important;color:#252723!important;padding:14mm!important;box-shadow:none!important}#interior-design-document img{max-height:245mm!important;break-inside:avoid}#interior-design-document section{break-inside:avoid}.interior-document-toolbar,.interior-document-section__controls,.interior-document-add{display:none!important}}@media(max-width:640px){.interior-document-toolbar{align-items:flex-start;flex-direction:column}.interior-document-toolbar__actions{width:100%;flex-wrap:wrap}.interior-document-paper{padding:28px 22px 34px}.interior-document-title{font-size:23px!important}}`}</style>
        {locatingRoom && floorPlan ? <RoomLocationDialog frame={perspectiveFrame} key={`${projectId}:${locatingRoom.id}:${floorPlan.assetId}:${locatingCadBoundary ? projectCadDrawing?.revision : ""}`} floorPlan={floorPlan} roomName={locatingRoom.name} theme={theme} initial={isRoomLocationValid(locatingRoom.location, floorPlanId) ? locatingRoom.location : undefined} initialMode={locationEditor?.mode} initialCamera={getRoomCamera(locatingRoom, floorPlanId)} cadLocation={getCadLocation(locatingRoom)} cadBoundary={Boolean(locatingCadBoundary)} annotations={rooms.filter((room) => room.id !== locatingRoom.id && isRoomLocationValid(room.location, floorPlanId)).map((room) => ({ name: room.name, location: room.location! }))} onCancel={() => setLocationEditor(undefined)} onConfirm={(location, camera) => saveRoomLocation(locatingRoom.id, location, camera)} /> : null}
        {refinementTarget ? <InteriorRefinementDialog key={refinementTarget.kind === "room" ? refinementTarget.roomId : refinementTarget.kind} title={refinementTarget.kind === "birdseye" ? "全屋概念草案" : refinementTarget.kind === "whole-home" ? "全屋鸟瞰汇总" : refinementRoom?.name || "房间已移除"} projectId={projectId} assets={imageAssets} nodes={projectNodes} connections={projectConnections} candidates={refinementCandidates} inputKey={refinementKey} preferredSourceId={refinementSelection?.sourceId || (pendingRefinement && JSON.stringify(pendingRefinement.target) === JSON.stringify(refinementTarget) ? pendingRefinement.sourceAssetId : undefined)} preferredResultId={refinementSelection?.resultId} excludedIds={excludedRefinements} error={error} onCancel={() => { setRefinementTarget(undefined); setRefinementSelection(undefined); }} onConfirm={addRefinement} /> : null}
        {ready && planEditor && floorPlan ? <Suspense fallback={
            <Modal open title="2D 平面布置" footer={null} onCancel={() => setPlanEditor(undefined)}>正在打开平面编辑器…</Modal>
        }>
            <FloorPlanEditor key={`${projectId}:${floorPlan.assetId}`} theme={theme} floorPlan={floorPlan}
                initial={floorPlanLayouts.find((layout) => layout.floorPlanId === floorPlan.assetId)}
                cadUnderlay={cadPlan && selectedCadReference?.planId === cadPlan.id ? { plan: cadPlan, layer: selectedCadReference.layer } : undefined}
                rooms={rooms} fixedRoomIds={cadBoundaryRoomIds} initialRoomId={planEditor.roomId} cameraForRoom={getPreviewCamera} perspectiveFrame={perspectiveFrame}
                furnitureCatalog={furnitureCatalog} importFurniture={async (item, signal) => (await importFurnitureItem(item, signal)).asset.assetId}
                onSave={savePlanLayout}
                onClose={() => setPlanEditor(undefined)} />
        </Suspense> : null}
    </>;
}
