import { nanoid } from "nanoid";
import i18n from "../../i18n";
import { dataUrlToFile } from "../../lib/image-utils";
import { CanvasNodeType, type CanvasNodeData } from "../../types/canvas";
import { canvasAssetMetadata } from "./asset-import";
import type { CanvasImageImporter } from "./contracts";

export const maskOverlayColor = "#2563eb";
export const maskOverlayAlpha = 0.4;

export async function createMaskImageNode(importImage: CanvasImageImporter, projectId: string, source: CanvasNodeData, maskDataUrl: string, title: string, signal?: AbortSignal): Promise<CanvasNodeData> {
    if (!source.metadata?.content) throw new Error("源图片不存在");
    const file = dataUrlToFile({ id: source.id, name: "mask.png", type: "image/png", dataUrl: maskDataUrl });
    const asset = await importImage(projectId, file, signal);
    signal?.throwIfAborted();
    if (asset.projectId !== projectId) throw new Error("蒙版结果不属于当前项目");
    return {
        id: nanoid(), type: CanvasNodeType.Image, title,
        position: { x: source.position.x, y: source.position.y + source.height + 96 },
        width: source.width, height: source.width * asset.height / asset.width,
        metadata: canvasAssetMetadata(asset),
    };
}

// Preserve the existing blue-overlay reference format for the canvas preview.
export function buildMaskOverlay(image: HTMLImageElement, selectionCanvas: HTMLCanvasElement) {
    const canvas = document.createElement("canvas");
    canvas.width = selectionCanvas.width;
    canvas.height = selectionCanvas.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法创建蒙版合成画布");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const overlay = document.createElement("canvas");
    overlay.width = canvas.width;
    overlay.height = canvas.height;
    const overlayContext = overlay.getContext("2d");
    if (!overlayContext) throw new Error("无法创建蒙版标注画布");
    overlayContext.drawImage(selectionCanvas, 0, 0);
    overlayContext.globalCompositeOperation = "source-in";
    overlayContext.fillStyle = maskOverlayColor;
    overlayContext.fillRect(0, 0, overlay.width, overlay.height);
    context.globalAlpha = maskOverlayAlpha;
    context.drawImage(overlay, 0, 0);
    return canvas.toDataURL("image/png");
}

export function buildMaskBinary(selectionCanvas: HTMLCanvasElement) {
    const canvas = document.createElement("canvas");
    canvas.width = selectionCanvas.width;
    canvas.height = selectionCanvas.height;
    const sourceContext = selectionCanvas.getContext("2d", { willReadFrequently: true });
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!sourceContext) throw new Error("无法读取蒙版标注画布");
    if (!context) throw new Error("无法创建二值蒙版画布");
    const source = sourceContext.getImageData(0, 0, canvas.width, canvas.height).data;
    const output = context.createImageData(canvas.width, canvas.height);
    for (let index = 0; index < source.length; index += 4) {
        // The main-project image gateway follows the OpenAI convention:
        // transparent pixels are regenerated and opaque white pixels stay unchanged.
        output.data[index] = 255;
        output.data[index + 1] = 255;
        output.data[index + 2] = 255;
        output.data[index + 3] = source[index + 3] > 0 ? 0 : 255;
    }
    context.putImageData(output, 0, 0);
    return canvas.toDataURL("image/png");
}

export async function compositeCanvasMaskEdit(sourceUrl: string, editedUrl: string, maskUrl: string, signal: AbortSignal) {
    const decode = async (url: string) => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.src = url;
        await image.decode();
        return image;
    };
    signal.throwIfAborted();
    const [source, edited, mask] = await Promise.all([decode(sourceUrl), decode(editedUrl), decode(maskUrl)]);
    signal.throwIfAborted();
    const { naturalWidth: width, naturalHeight: height } = source;
    if (mask.naturalWidth !== width || mask.naturalHeight !== height) {
        throw new Error(i18n.t("canvas.editors.maskSourceSizeMismatch"));
    }
    const scaledEditHeight = edited.naturalHeight * width / edited.naturalWidth;
    if (Math.abs(scaledEditHeight - height) > 1) {
        throw new Error(i18n.t("canvas.editors.maskResultRatioMismatch"));
    }
    const createLayer = () => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error(i18n.t("canvas.projectPage.maskFailed"));
        return { canvas, context };
    };
    const selection = createLayer();
    selection.context.fillRect(0, 0, width, height);
    selection.context.globalCompositeOperation = "destination-out";
    selection.context.drawImage(mask, 0, 0);

    const feather = createLayer();
    feather.context.filter = "blur(3px)";
    feather.context.drawImage(selection.canvas, 0, 0);
    feather.context.filter = "none";
    // Keep the feather within the selection so pixels beyond it receive no contribution.
    feather.context.globalCompositeOperation = "destination-in";
    feather.context.drawImage(selection.canvas, 0, 0);

    const patch = createLayer();
    patch.context.drawImage(edited, 0, 0, width, height);
    patch.context.globalCompositeOperation = "destination-in";
    patch.context.drawImage(feather.canvas, 0, 0);

    const result = createLayer();
    result.context.drawImage(source, 0, 0);
    result.context.globalCompositeOperation = "destination-out";
    result.context.drawImage(feather.canvas, 0, 0);
    result.context.globalCompositeOperation = "lighter";
    result.context.drawImage(patch.canvas, 0, 0);

    const blob = await new Promise<Blob>((resolve, reject) => result.canvas.toBlob((value) => {
        if (value) resolve(value);
        else reject(new Error(i18n.t("canvas.projectPage.maskFailed")));
    }, "image/png"));
    signal.throwIfAborted();
    return blob;
}
