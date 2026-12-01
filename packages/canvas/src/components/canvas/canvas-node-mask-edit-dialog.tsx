import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Button, Checkbox, Input, Modal, Slider, Tooltip } from "antd";
import { Brush, Eraser, ImagePlus, Redo2, RotateCcw, Undo2, WandSparkles, X, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslation } from "react-i18next";

import { readImageMeta } from "../../lib/image-utils";
import { buildMaskBinary, maskOverlayAlpha, maskOverlayColor } from "../../features/canvas/mask-image";
import type { CanvasMaskRefinementRequest, CanvasMaskRefinementResult } from "../../features/canvas/mask-refinement";
import { commitCanvasMaskStroke, redoCanvasMaskStroke, resetCanvasMaskStrokeHistory, undoCanvasMaskStroke, type CanvasMaskStroke, type CanvasMaskDrawMode, type CanvasMaskPoint } from "../../features/canvas/mask-stroke-history";
import { useImageEditorViewport } from "./use-image-editor-viewport";
import { AssetPickerModal } from "./asset-picker-modal";
import type { CanvasAssetLibrary } from "../../features/canvas/asset-library";
import type { ReferenceImage } from "../../types/image";

export type CanvasImageMaskEditPayload = {
    prompt: string;
    maskDataUrl: string;
    action: "export" | "generate";
    intent: "edit";
    reference?: ReferenceImage;
    keepOutsideMask?: boolean;
};

type BrushPreview = { x: number; y: number; size: number; adjusting: boolean };
type MaskEdit = CanvasMaskStroke | ImageData;
type RefineMask = (mask: Pick<CanvasMaskRefinementRequest, "maskDataUrl" | "positiveMaskDataUrl" | "negativeMaskDataUrl">, signal: AbortSignal) => Promise<CanvasMaskRefinementResult>;

const defaultBrushSize = 100;

export function CanvasNodeMaskEditDialog({ dataUrl, open, saving = false, canGenerate = true, library, onClose, onConfirm, onRefine }: { dataUrl: string; open: boolean; saving?: boolean; canGenerate?: boolean; library?: CanvasAssetLibrary; onClose: () => void; onConfirm: (payload: CanvasImageMaskEditPayload) => void; onRefine?: RefineMask }) {
    const { t } = useTranslation();
    const maskCanvasRef = useRef<HTMLCanvasElement>(null);
    const previewCanvasRef = useRef<HTMLCanvasElement>(null);
    const drawingRef = useRef<{ active: boolean; stroke: CanvasMaskStroke | null }>({ active: false, stroke: null });
    const brushAdjustRef = useRef<{ active: boolean; pointerId: number; startX: number; startSize: number; previewX: number; previewY: number } | null>(null);
    const historyRef = useRef(resetCanvasMaskStrokeHistory<MaskEdit>());
    const refinementRef = useRef<AbortController | null>(null);
    const [refining, setRefining] = useState(false);
    const editingLocked = saving || refining;
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [prompt, setPrompt] = useState("");
    const [reference, setReference] = useState<ReferenceImage>();
    const [referencePickerOpen, setReferencePickerOpen] = useState(false);
    const [keepOutsideMask, setKeepOutsideMask] = useState(false);
    const [brushSize, setBrushSize] = useState(defaultBrushSize);
    const [mode, setMode] = useState<CanvasMaskDrawMode>("paint");
    const [error, setError] = useState("");
    const [historySize, setHistorySize] = useState(0);
    const [redoSize, setRedoSize] = useState(0);
    const [brushPreview, setBrushPreview] = useState<BrushPreview | null>(null);
    const viewport = useImageEditorViewport(image, open);

    useEffect(() => {
        if (!open) return;
        setPrompt("");
        setReference(undefined);
        setReferencePickerOpen(false);
        setKeepOutsideMask(false);
        setBrushSize(defaultBrushSize);
        setMode("paint");
        setError("");
        setRefining(false);
        setHistorySize(0);
        setRedoSize(0);
        setBrushPreview(null);
        historyRef.current = resetCanvasMaskStrokeHistory<MaskEdit>();
        brushAdjustRef.current = null;
        drawingRef.current = { active: false, stroke: null };
        void readImageMeta(dataUrl).then(setImage);
        return () => {
            refinementRef.current?.abort();
            refinementRef.current = null;
        };
    }, [dataUrl, open]);

    useEffect(() => {
        clearCanvas(maskCanvasRef.current);
        clearCanvas(previewCanvasRef.current);
    }, [image]);

    const draw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (saving || refinementRef.current) return;
        const point = readCanvasPoint(event.currentTarget, event.clientX, event.clientY);
        const maskCanvas = maskCanvasRef.current;
        const context = maskCanvas?.getContext("2d", { willReadFrequently: true });
        const previewContext = previewCanvasRef.current?.getContext("2d");
        const stroke = drawingRef.current.stroke;
        if (!maskCanvas || !context || !previewContext || !stroke) return;
        configureStrokeContext(context, stroke);
        configurePreviewStrokeContext(previewContext, stroke);
        const last = stroke.points.at(-1);
        drawMaskStroke(context, last || point, point, stroke.size);
        drawMaskStroke(previewContext, last || point, point, stroke.size);
        stroke.points.push(point);
        if (stroke.mode === "paint") {
            setError("");
        }
    };

    const updateBrushPreview = (event: ReactPointerEvent<HTMLCanvasElement>, size = brushSize, adjusting = false) => {
        setBrushPreview({
            x: event.clientX,
            y: event.clientY,
            size,
            adjusting,
        });
    };

    const startDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (saving || refinementRef.current) return;
        if ((event.button === 0 || event.button === 2) && event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            brushAdjustRef.current = {
                active: true,
                pointerId: event.pointerId,
                startX: event.clientX,
                startSize: brushSize,
                previewX: event.clientX,
                previewY: event.clientY,
            };
            updateBrushPreview(event, brushSize, true);
            return;
        }
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        updateBrushPreview(event);
        drawingRef.current = { active: true, stroke: { mode, size: brushSize, points: [] } };
        draw(event);
    };

    const moveDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (saving || refinementRef.current) return;
        const brushAdjust = brushAdjustRef.current;
        if (brushAdjust?.active && event.pointerId === brushAdjust.pointerId) {
            event.preventDefault();
            event.stopPropagation();
            const nextSize = clampBrushSize(brushAdjust.startSize + event.clientX - brushAdjust.startX);
            setBrushSize(nextSize);
            setBrushPreview({
                x: brushAdjust.previewX,
                y: brushAdjust.previewY,
                size: nextSize,
                adjusting: true,
            });
            return;
        }
        updateBrushPreview(event);
        if (!drawingRef.current.active) return;
        event.preventDefault();
        draw(event);
    };

    const stopDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const brushAdjust = brushAdjustRef.current;
        if (brushAdjust?.active && event.pointerId === brushAdjust.pointerId) {
            brushAdjustRef.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            updateBrushPreview(event, brushSize);
            return;
        }
        const stroke = drawingRef.current.stroke;
        drawingRef.current = { active: false, stroke: null };
        if (stroke?.points.length) {
            historyRef.current = commitCanvasMaskStroke(historyRef.current, stroke);
            setHistorySize(historyRef.current.undo.length);
            setRedoSize(historyRef.current.redo.length);
        }
    };

    const undoMask = useCallback(() => {
        if (saving || refinementRef.current || drawingRef.current.active || !historyRef.current.undo.length) return;
        historyRef.current = undoCanvasMaskStroke(historyRef.current);
        setHistorySize(historyRef.current.undo.length);
        setRedoSize(historyRef.current.redo.length);
        replayMask(historyRef.current.undo, maskCanvasRef.current, previewCanvasRef.current);
        setError("");
    }, [saving]);

    const redoMask = useCallback(() => {
        if (saving || refinementRef.current || drawingRef.current.active || !historyRef.current.redo.length) return;
        historyRef.current = redoCanvasMaskStroke(historyRef.current);
        setHistorySize(historyRef.current.undo.length);
        setRedoSize(historyRef.current.redo.length);
        replayMask(historyRef.current.undo, maskCanvasRef.current, previewCanvasRef.current);
        setError("");
    }, [saving]);

    const resetMask = () => {
        if (saving || refinementRef.current) return;
        historyRef.current = resetCanvasMaskStrokeHistory<MaskEdit>();
        setHistorySize(0);
        setRedoSize(0);
        clearCanvas(maskCanvasRef.current);
        clearCanvas(previewCanvasRef.current);
        setError("");
    };

    const refineMask = async () => {
        const canvas = maskCanvasRef.current;
        if (!onRefine || !canvas || saving || refinementRef.current || drawingRef.current.active) return;
        const controller = new AbortController();
        refinementRef.current = controller;
        setRefining(true);
        setError("");
        try {
            if (!canvasHasPaint(canvas)) return setError(t("canvas.editors.maskRequired"));
            const result = await onRefine({
                maskDataUrl: buildMaskBinary(canvas),
                positiveMaskDataUrl: canvas.toDataURL("image/png"),
                negativeMaskDataUrl: buildNegativeMask(historyRef.current.undo, canvas),
            }, controller.signal);
            controller.signal.throwIfAborted();
            const selection = await decodeRefinedMask(result.maskDataUrl, canvas, t("canvas.editors.maskRefinementFailed"));
            controller.signal.throwIfAborted();
            historyRef.current = { undo: [...historyRef.current.undo, selection], redo: [] };
            replayMask(historyRef.current.undo, canvas, previewCanvasRef.current);
            setHistorySize(historyRef.current.undo.length);
            setRedoSize(0);
        } catch (error) {
            if (!controller.signal.aborted) setError(error instanceof Error ? error.message : t("canvas.editors.maskRefinementFailed"));
        } finally {
            if (refinementRef.current === controller) {
                refinementRef.current = null;
                setRefining(false);
            }
        }
    };

    useEffect(() => {
        if (!open) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (referencePickerOpen) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input,textarea,[contenteditable='true']")) return;
            const key = event.key.toLowerCase();
            const modifier = (event.metaKey || event.ctrlKey) && !event.altKey;
            const isUndo = modifier && !event.shiftKey && key === "z";
            const isRedo = modifier && ((event.shiftKey && key === "z") || (!event.shiftKey && key === "y"));
            if (!isUndo && !isRedo) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (isRedo) redoMask();
            else undoMask();
        };
        window.addEventListener("keydown", handleKeyDown, true);
        return () => window.removeEventListener("keydown", handleKeyDown, true);
    }, [open, redoMask, undoMask, referencePickerOpen]);

    const submit = (action: CanvasImageMaskEditPayload["action"]) => {
        if (saving || refinementRef.current || (action === "generate" && !canGenerate)) return;
        const nextPrompt = prompt.trim();
        const canvas = maskCanvasRef.current;
        if (action === "generate" && !nextPrompt) return setError(t("canvas.editors.maskPromptRequired"));
        if (!canvas) return;
        try {
            if (!canvasHasPaint(canvas)) return setError(t("canvas.editors.maskRequired"));
            onConfirm({ prompt: nextPrompt, maskDataUrl: buildMaskBinary(canvas), action, intent: "edit",
                ...(action === "generate" ? { reference, keepOutsideMask } : {}),
            });
        } catch (error) {
            setError(error instanceof Error ? error.message : t("canvas.projectPage.maskFailed"));
        }
    };

    return <>
        <Modal className="canvas-overlay-modal" title={null} open={open && Boolean(dataUrl)} onCancel={() => { if (!saving) onClose(); }} closable={!saving} keyboard={!saving} footer={null} width={980} centered destroyOnHidden transitionName="" maskTransitionName="">
            <div className="grid gap-5 lg:grid-cols-[minmax(360px,1fr)_320px]" data-canvas-no-zoom>
                <div
                    ref={viewport.viewportRef}
                    {...viewport.panHandlers}
                    className={`relative h-[min(68vh,720px)] min-h-[360px] rounded-xl border border-black/10 bg-transparent dark:border-white/10 ${viewport.scrollClassName} ${viewport.isPanning ? "cursor-grabbing" : viewport.spacePressed ? "cursor-grab" : ""}`}
                >
                    <div className="relative" style={viewport.contentStyle}>
                        <div ref={viewport.stageRef} className="absolute isolate overflow-hidden rounded-lg bg-transparent select-none [backface-visibility:hidden] [contain:layout_paint] [transform:translateZ(0)]" style={viewport.stageStyle}>
                            {image ? (
                                <>
                                    <canvas ref={maskCanvasRef} width={image.width} height={image.height} className="hidden" />
                                    <div className="absolute left-0 top-0 [backface-visibility:hidden]" style={viewport.mediaStyle}>
                                        <img src={dataUrl} alt="" className="absolute inset-0 block h-full w-full bg-transparent object-contain" draggable={false} />
                                        <canvas
                                            ref={previewCanvasRef}
                                            width={image.width}
                                            height={image.height}
                                            className="absolute inset-0 h-full w-full cursor-none touch-none"
                                            style={{ opacity: maskOverlayAlpha }}
                                            onPointerDown={startDraw}
                                            onPointerMove={moveDraw}
                                            onPointerUp={stopDraw}
                                            onPointerCancel={stopDraw}
                                            onPointerEnter={(event) => updateBrushPreview(event)}
                                            onPointerLeave={() => {
                                                if (!drawingRef.current.active && !brushAdjustRef.current?.active) setBrushPreview(null);
                                            }}
                                            onContextMenu={(event) => event.preventDefault()}
                                        />
                                    </div>
                                </>
                            ) : null}
                        </div>
                    </div>
                </div>
                {brushPreview
                    ? createPortal(
                          <div
                              className={`pointer-events-none fixed z-[1100] rounded-full border-2 ${brushPreview.adjusting ? "border-[#fbbf24] bg-black/10" : "border-white/90 bg-black/5"} shadow-[0_0_0_1px_rgba(0,0,0,.8)]`}
                              style={{ left: brushPreview.x, top: brushPreview.y, width: Math.max(4, brushPreview.size * viewport.imageScale), aspectRatio: 1, transform: "translate(-50%, -50%)" }}
                          >
                              {brushPreview.adjusting ? <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-black/75 px-1.5 py-0.5 text-xs font-semibold text-white">{brushSize}px</span> : null}
                          </div>,
                          document.body,
                      )
                    : null}

                <div className="flex min-h-[360px] flex-col gap-5">
                    <div>
                        <h2 className="text-xl font-semibold">{t("canvas.editors.maskTitle")}</h2>
                        <div className="mt-2 text-sm opacity-60">{image ? `${image.width} x ${image.height}px` : t("canvas.editors.loading")}</div>
                        <div className="mt-2 text-xs leading-5 opacity-55">{t("canvas.editors.maskHint")}</div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        <Button disabled={editingLocked} type={mode === "paint" ? "primary" : "default"} icon={<Brush className="size-4" />} onClick={() => setMode("paint")}>
                            {t("canvas.editors.brush")}
                        </Button>
                        <Button disabled={editingLocked} type={mode === "erase" ? "primary" : "default"} icon={<Eraser className="size-4" />} onClick={() => setMode("erase")}>
                            {t("canvas.editors.erase")}
                        </Button>
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-black/10 px-2 py-1 dark:border-white/10">
                        <Tooltip title={t("canvas.editors.undoMaskTitle")}>
                            <Button type="text" icon={<Undo2 className="size-4" />} disabled={editingLocked || !historySize} aria-label={t("canvas.editors.undoMask")} onClick={undoMask} />
                        </Tooltip>
                        <Tooltip title={t("canvas.editors.redoMaskTitle")}>
                            <Button type="text" icon={<Redo2 className="size-4" />} disabled={editingLocked || !redoSize} aria-label={t("canvas.editors.redoMask")} onClick={redoMask} />
                        </Tooltip>
                        <div className="flex items-center gap-1">
                            <Tooltip title={t("canvas.editors.zoomOut")}>
                                <Button type="text" icon={<ZoomOut className="size-4" />} disabled={!viewport.canZoomOut} aria-label={t("canvas.editors.zoomOut")} onClick={viewport.zoomOut} />
                            </Tooltip>
                            <button type="button" className="min-w-14 text-center text-xs font-semibold tabular-nums opacity-70" onClick={viewport.resetZoom}>
                                {Math.round(viewport.zoom * 100)}%
                            </button>
                            <Tooltip title={t("canvas.editors.zoomIn")}>
                                <Button type="text" icon={<ZoomIn className="size-4" />} disabled={!viewport.canZoomIn} aria-label={t("canvas.editors.zoomIn")} onClick={viewport.zoomIn} />
                            </Tooltip>
                        </div>
                    </div>

                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-sm">
                            <span className="font-medium opacity-75">{t("canvas.editors.brushSize")}</span>
                            <span className="font-semibold">{brushSize}px</span>
                        </div>
                        <Slider disabled={editingLocked} min={8} max={160} step={2} value={brushSize} onChange={setBrushSize} />
                        {onRefine ? <Button type="text" loading={refining} disabled={saving || !historySize} icon={<WandSparkles className="size-4" />} onClick={() => void refineMask()}>
                            {t("canvas.editors.maskRefine")}
                        </Button> : null}
                    </div>

                    <div className="space-y-2">
                        <div className="text-sm font-medium opacity-75">{t("canvas.editors.editInstructions")}</div>
                        <Input.TextArea
                            disabled={saving}
                            rows={6}
                            value={prompt}
                            status={error && !prompt.trim() ? "error" : undefined}
                            placeholder={t("canvas.editors.maskPlaceholder")}
                            onChange={(event) => {
                                setPrompt(event.target.value);
                                setError("");
                            }}
                        />
                        {error ? <div role="alert" className="text-xs font-medium text-[#ef4444]">{error}</div> : null}
                    </div>

                    {canGenerate ? <div className="space-y-2">
                        {library ? reference ? <div className="flex min-w-0 items-center gap-2 text-xs">
                            <img src={reference.dataUrl} alt="" className="size-9 shrink-0 rounded object-contain" />
                            <span className="min-w-0 flex-1 truncate" title={reference.name}>{reference.name}</span>
                            <Button type="text" size="small" disabled={editingLocked} aria-label={t("canvas.editors.maskRemoveReference")} icon={<X className="size-4" />} onClick={() => setReference(undefined)} />
                        </div> : <Button type="text" size="small" disabled={editingLocked} icon={<ImagePlus className="size-4" />} onClick={() => setReferencePickerOpen(true)}>{t("canvas.editors.maskAddReference")}</Button> : null}
                        <Checkbox checked={keepOutsideMask} disabled={editingLocked} onChange={(event) => setKeepOutsideMask(event.target.checked)}>{t("canvas.editors.maskKeepOutside")}</Checkbox>
                        {keepOutsideMask ? <p className="text-xs opacity-60">{t("canvas.editors.maskKeepOutsideHint")}</p> : null}
                    </div> : null}

                    <div className="mt-auto flex items-center justify-between gap-2">
                        <Button disabled={editingLocked} icon={<RotateCcw className="size-4" />} onClick={resetMask}>
                            {t("canvas.editors.reset")}
                        </Button>
                        <div className="flex items-center gap-2">
                            <Button disabled={editingLocked} icon={<ImagePlus className="size-4" />} onClick={() => submit("export")}>
                                {t("canvas.editors.maskExport")}
                            </Button>
                            {canGenerate ? <Button disabled={editingLocked} type="primary" icon={<WandSparkles className="size-4" />} onClick={() => submit("generate")}>
                                {t("canvas.editors.maskGenerate")}
                            </Button> : null}
                        </div>
                    </div>
                </div>
            </div>
        </Modal>
        {library ? <AssetPickerModal open={referencePickerOpen} library={library} defaultTab="project" imageOnly onClose={() => setReferencePickerOpen(false)} onInsert={(item) => {
            if (item.kind !== "image") return;
            setReference({ id: item.asset?.assetId ?? "mask-edit-reference", assetId: item.asset?.assetId, name: item.title,
                type: item.asset?.mimeType || "image/png", dataUrl: item.dataUrl, storageKey: item.storageKey ?? item.asset?.storageRef?.key });
            setReferencePickerOpen(false);
        }} /> : null}
    </>;
}

function readCanvasPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number): CanvasMaskPoint {
    const rect = canvas.getBoundingClientRect();
    return {
        x: ((clientX - rect.left) / Math.max(1, rect.width)) * canvas.width,
        y: ((clientY - rect.top) / Math.max(1, rect.height)) * canvas.height,
    };
}

function clampBrushSize(value: number) {
    return Math.min(160, Math.max(8, Math.round(value / 2) * 2));
}

function clearCanvas(canvas: HTMLCanvasElement | null) {
    const context = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
}

function drawMaskStroke(context: CanvasRenderingContext2D, from: CanvasMaskPoint, to: CanvasMaskPoint, size: number) {
    if (from.x === to.x && from.y === to.y) {
        context.beginPath();
        context.arc(to.x, to.y, size / 2, 0, Math.PI * 2);
        context.fill();
        return;
    }
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
}

function configureStrokeContext(context: CanvasRenderingContext2D, stroke: CanvasMaskStroke) {
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = stroke.size;
    context.globalCompositeOperation = stroke.mode === "paint" ? "source-over" : "destination-out";
    context.strokeStyle = "#000";
    context.fillStyle = "#000";
}

function configurePreviewStrokeContext(context: CanvasRenderingContext2D, stroke: CanvasMaskStroke) {
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = stroke.size;
    context.globalCompositeOperation = stroke.mode === "paint" ? "source-over" : "destination-out";
    context.strokeStyle = maskOverlayColor;
    context.fillStyle = maskOverlayColor;
}

function replayMask(strokes: MaskEdit[], maskCanvas: HTMLCanvasElement | null, previewCanvas: HTMLCanvasElement | null) {
    const context = maskCanvas?.getContext("2d", { willReadFrequently: true });
    const previewContext = previewCanvas?.getContext("2d");
    if (!maskCanvas || !context || !previewCanvas || !previewContext) return;
    context.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    previewContext.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    for (const stroke of strokes) {
        if (!("points" in stroke)) {
            context.putImageData(stroke, 0, 0);
            previewContext.putImageData(stroke, 0, 0);
            previewContext.globalCompositeOperation = "source-in";
            previewContext.fillStyle = maskOverlayColor;
            previewContext.fillRect(0, 0, previewCanvas.width, previewCanvas.height);
            continue;
        }
        configureStrokeContext(context, stroke);
        configurePreviewStrokeContext(previewContext, stroke);
        stroke.points.forEach((point, index) => {
            const previous = stroke.points[index - 1] || point;
            drawMaskStroke(context, previous, point, stroke.size);
            drawMaskStroke(previewContext, previous, point, stroke.size);
        });
    }
}

function buildNegativeMask(edits: MaskEdit[], source: HTMLCanvasElement) {
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法读取擦除区域");
    for (const edit of edits) {
        if (!("points" in edit)) continue;
        configureStrokeContext(context, { ...edit, mode: edit.mode === "erase" ? "paint" : "erase" });
        edit.points.forEach((point, index) => drawMaskStroke(context, edit.points[index - 1] || point, point, edit.size));
    }
    return canvas.toDataURL("image/png");
}

async function decodeRefinedMask(dataUrl: string, source: HTMLCanvasElement, errorMessage: string) {
    if (!dataUrl.startsWith("data:image/png;base64,")) throw new Error(errorMessage);
    const image = new Image();
    image.src = dataUrl;
    await image.decode().catch(() => { throw new Error(errorMessage); });
    if (image.naturalWidth !== source.width || image.naturalHeight !== source.height) throw new Error(errorMessage);
    const canvas = document.createElement("canvas");
    canvas.width = source.width;
    canvas.height = source.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error(errorMessage);
    context.drawImage(image, 0, 0);
    const selection = context.getImageData(0, 0, canvas.width, canvas.height);
    let hasSelection = false;
    for (let index = 3; index < selection.data.length; index += 4) {
        const selected = selection.data[index] < 128;
        selection.data[index] = selected ? 255 : 0;
        hasSelection ||= selected;
    }
    if (!hasSelection) throw new Error(errorMessage);
    return selection;
}

function canvasHasPaint(canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return false;
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let index = 3; index < data.length; index += 4) {
        if (data[index] > 0) return true;
    }
    return false;
}
