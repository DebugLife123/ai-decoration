export async function readInteriorResultImage(url: string, name: string, signal: AbortSignal): Promise<File> {
    signal.throwIfAborted();
    const remote = /^https?:\/\//i.test(url);
    let response: Response;
    let blob: Blob;
    try {
        response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`图片读取失败（HTTP ${response.status}）。`);
        blob = await response.blob();
    } catch (cause) {
        signal.throwIfAborted();
        const detail = cause instanceof TypeError ? "网络连接中断或浏览器无法访问该地址。" : cause instanceof Error ? cause.message : "图片读取失败。";
        throw new Error(`${remote ? "网关已返回图片地址，浏览器下载失败" : `读取图片「${name}」失败`}。${detail}`, { cause });
    }
    signal.throwIfAborted();
    if (!blob.size) throw new Error("生成结果图片为空，无法保存。");
    return new File([blob], name, { type: blob.type || "image/png" });
}
