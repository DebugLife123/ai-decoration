import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { callAiChat, isAiTimeoutError, parseAiJsonObject, type AiGatewayConfig } from "./ai-gateway";
import { normalizeRoomFurniturePlan, normalizeRoomLayout, type InteriorRoomLayoutRequest } from "../src/interior-room-layout";
import { isRoomCameraValid, normalizeRoomPolygon } from "../src/room-location";
import { roomPerspectiveVersion } from "../src/room-perspective";
import { parseFurnitureMatches, type FurnitureMatchRequest } from "../src/room-furniture-matching";
import type { CadRoomFurnitureInput, CadRoomFurnitureSuggestion } from "../src/cad-room-furniture-recognition";
import type { InteriorRoomDetectionRequest } from "../src/interior-room-detection-ai";
const cadFurnitureSymbols: Record<CadRoomFurnitureSuggestion["symbol"], string> = {
    sofa: "沙发", chair: "椅子或凳子", bed: "床", table: "桌或几", round: "圆桌、圆几或用途未明的圆形家具", cabinet: "柜体",
};

function normalizeCadFurniture(raw: string, input: CadRoomFurnitureInput) {
    const { furniture: items } = parseAiJsonObject(raw);
    if (!Array.isArray(items)) throw new Error("AI 返回的 CAD 家具清单格式不完整。");
    const available = new Set(input.entities.map(({ id }) => id));
    const furniture: CadRoomFurnitureSuggestion[] = [];
    for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const { ids, symbol, name, front } = item as Partial<CadRoomFurnitureSuggestion>;
        if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || ids.some((id) => !available.has(id))
            || typeof symbol !== "string" || !Object.hasOwn(cadFurnitureSymbols, symbol)) continue;
        const direction = Array.isArray(front) && front.length === 2 && front.every(Number.isFinite) && Math.hypot(...front) > 0;
        furniture.push({ ids, symbol, ...(typeof name === "string" ? { name: name.trim().slice(0, 60) } : {}),
            ...(direction ? { front } : {}) });
    }
    return { furniture, skipped: items.length - furniture.length };
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body));
}

async function readBody<T = InteriorRoomDetectionRequest>(req: IncomingMessage) {
    const decoder = new TextDecoder();
    let body = "";
    for await (const chunk of req) body += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    body += decoder.decode();
    return JSON.parse(body) as T;
}

function responseText(payload: any) {
    const content = payload?.choices?.[0]?.message?.content;
    return Array.isArray(content) ? content.map((item: { text?: string }) => item.text || "").join("") : typeof content === "string" ? content : "";
}

function normalizeRooms(raw: string) {
    const parsed = parseAiJsonObject(raw);
    if (!Array.isArray(parsed.rooms)) throw new Error("AI 返回的房间清单格式不完整。");
    const rooms = parsed.rooms.flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const room = item as { name?: unknown; type?: unknown; locationHint?: unknown; points?: unknown };
        const name = typeof room.name === "string" ? room.name.trim() : "";
        const requestedType = typeof room.type === "string" ? room.type.trim() : "其他";
        const type = ["客厅", "卧室", "餐厨", "书房", "卫生间", "阳台", "玄关", "其他"].includes(requestedType) ? requestedType : "其他";
        const locationHint = typeof room.locationHint === "string" ? room.locationHint.trim() : "";
        const points = normalizeRoomPolygon(room.points);
        return name ? [{ name, type, brief: "", locationHint, points }] : [];
    });
    if (!rooms.length) throw new Error("AI 没有识别到可确认的房间。");
    return { rooms };
}

export function createRoomDetectionGateway(config: AiGatewayConfig): Plugin {
    const install = (server: { middlewares: { use: (path: string, handler: (...args: any[]) => void) => void } }) => {
        server.middlewares.use("/api/ai/detect-rooms", async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
            if (req.method !== "POST") return next();
            if (!config.apiKey) return sendJson(res, 503, { error: "尚未配置 AI 服务密钥，请在画布模块根目录 .env 中设置 CODEX2API_API_KEY。" });
            const connection = new AbortController();
            const disconnect = () => connection.abort();
            res.once("close", disconnect);
            try {
                const input = await readBody(req);
                if (!input.imageDataUrl?.startsWith("data:image/")) return sendJson(res, 400, { error: "请先选择有效的户型图片。" });
                const cadLabels = input.source === "cad" && Array.isArray(input.cadLabels) ? input.cadLabels.slice(0, 100).flatMap((label) => {
                    if (!label || typeof label.name !== "string" || !label.point
                        || ![label.point.x, label.point.y].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return [];
                    return [{ name: label.name.slice(0, 24), point: [label.point.x, label.point.y].map((value) => +value.toFixed(4)) }];
                }) : [];
                const prompt = [
                    "识别整张户型图的房间名称、类型和范围。按墙体、门洞和用途区分区域，结合图中文字与家具符号判断房间用途。只做房间定位，家具符号用于判断用途，无需逐件盘点。标注框可帮助定位开放区域，标注线、箭头和家具符号均不是墙体。",
                    "从上到下、从左到右返回各空间，每处只返回一次。同类型的独立房间分别列出，无文字也要识别。开放区域按可辨认的用途区分，厨房和餐厅仅在确属同一开放区域时合并。用途不明时命名为待确认空间，类型为其他；公共走道可省略。",
                    "沿可用空间的内侧轮廓依次标出拐角。L 形、凹位、缺角或斜墙都要保留，门洞沿门槛相接，开放区沿用途交界收尾。避免跨入邻室、墙外或走道。矩形房间可用四个点。顶点首尾自动闭合，不重复起点，不交叉，也无需沿直线增加中间点。看不清范围时省略 points。",
                    ...(input.source === "cad" ? [
                        "输入来自 CAD。优先沿用图中的中文房名，蓝绿色房名来自原图文字并重新描画。分别划出有清晰用途和边界的客厅、餐厅、过厅、走廊等区域，开放相连也可以分别记录。图中相机视线扇形、家具和装饰线不参与划分边界。为同层各空间返回尽量贴合可用区域且彼此不重叠的范围。",
                        ...(cadLabels.length ? ["图面文字及锚点（0 到 1） " + JSON.stringify(cadLabels)
                            + "。这是来自 CAD 的原始标签。结合墙体和用途判断范围，相连的附属功能标记可归入同一房间。"] : []),
                    ] : []),
                    '只返回 JSON：{"rooms":[{"name":string,"type":"客厅"|"卧室"|"餐厨"|"书房"|"卫生间"|"阳台"|"玄关"|"其他","locationHint":string,"points":[{"x":number,"y":number}]}]}。locationHint 是简短方位，points 是按整张图片归一化的轮廓点，左上 (0,0)，右下 (1,1)。',
                ].join("\n\n");
                const signal = input.source === "cad" ? AbortSignal.any([connection.signal, AbortSignal.timeout(100_000)]) : connection.signal;
                const payload = await callAiChat(config, { model: config.model, temperature: 0, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: input.imageDataUrl, detail: "high" } }] }] }, signal);
                sendJson(res, 200, normalizeRooms(responseText(payload)));
            } catch (error) {
                if (connection.signal.aborted) return;
                const timeout = isAiTimeoutError(error) || (error instanceof Error && error.name === "TimeoutError");
                sendJson(res, timeout ? 504 : 502, { error: timeout ? "视觉服务未在时限内返回房间范围。"
                    : error instanceof Error ? error.message : "户型房间识别失败，请稍后重试。" });
            } finally {
                res.off("close", disconnect);
            }
        });
        server.middlewares.use("/api/ai/analyze-room-layout", async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
            if (req.method !== "POST") return next();
            if (!config.apiKey) return sendJson(res, 503, { error: "尚未配置 AI 服务密钥，无法识别房间家具和机位。" });
            const connection = new AbortController();
            const disconnect = () => connection.abort();
            res.once("close", disconnect);
            try {
                const input = await readBody<InteriorRoomLayoutRequest>(req);
                if (typeof input.imageDataUrl !== "string" || !input.imageDataUrl.startsWith("data:image/") || !input.roomName?.trim() || !input.roomType?.trim()
                    || !Array.isArray(input.points) || input.points.length < 3 || input.points.some((point) => !point || ![point.x, point.y].every((value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1))
                    || (input.camera !== undefined && !isRoomCameraValid(input.camera))) return sendJson(res, 400, { error: "请提供有效的户型图、房间位置和拍摄方向（如已标注）。" });
                let manualFurniturePlan;
                if (input.preserveFurniturePlan === true) {
                    try { manualFurniturePlan = normalizeRoomFurniturePlan(input.furniturePlan); }
                    catch (error) { return sendJson(res, 400, { error: error instanceof Error ? error.message : "请补全当前家具清单后重试。" }); }
                }
                const prompt = [
                    "你是室内设计工作台的视觉布局分析师。图像左上角为(0,0)、右下角为(1,1)，x向右、y向下。彩色框标示目标范围，不是墙体；明确后加的拍摄箭头表示站位和观察方向，不是家具或建筑构件。看整张图判断相邻空间，但只盘点目标房间的家具。",
                    `目标房间：${input.roomName}，类型：${input.roomType}。输入图中的房间多边形：${JSON.stringify(input.points)}。`,
                    ...(input.cadCrop === true ? [
                        "输入是从 DXF 绘制的房间局部。蓝色虚线是房间范围，红色箭头是本次机位。先排除原图中的视线扇形、放射线、尺寸线和符号。只把明确成对的墙边、墙体填充和有明确连接关系的实体线识别成墙。只有图中能够辨认的通道、门窗和墙段才写进结果。",
                        "按完整家具轮廓数件数。相叠但各自闭合的大小圆形家具，可辨认时分别计件。用简短词记录大致位置和相邻关系。圆形轮廓与座具、茶几或边几之间无法区分时保留形状和位置，类别写为用途未明的家具，不指定具体品类。",
                    ] : []),
                    ...(manualFurniturePlan ? [`工作流已有家具清单，机位必须依据此清单规划，返回时原样保留家具清单：${JSON.stringify(manualFurniturePlan)}。刷新机位不重新识别或改写清单；空清单表示不将图中原家具视为必须保留项。`] : []),
                    "先辨认墙、门洞、窗和家具顶视符号，再逐件清点目标房间中的家具和图纸上明确画出的地毯等陈设。注意独立休闲椅、边几、电视柜、书桌等容易漏掉的物件。记录能看清的类别、数量、相对位置和朝向；无法确定数量填null，不要猜测尺寸、品牌或看不清的家具。没有家具符号时 furniturePlan 返回空数组。",
                    input.camera
                        ? `本房间已选定机位，采用以下坐标，忽略原图中冲突的箭头：${JSON.stringify(input.camera)}。原样返回 camera。`
                        : "只返回一个机位。如果有明确指向目标房间的后加拍摄箭头，原样读取箭尾和箭尖，origin 为 plan。门扇弧线、尺寸箭头、电视视线和指北针都不是拍摄箭头。否则优先从目标房间入口或相连的开放过厅选可站立的空地，沿户型横轴或纵轴朝室内可辨认的结构取景。水平时 start.y 与 end.y 必须相同，竖直时 start.x 与 end.x 必须相同。检查站位和视线，避免穿墙或站进家具，origin 为 ai。",
                    "space 用一两句记录图上看得清的真实墙体、门窗和开放交界及其图纸方位，例如房间左侧连通阳台、右侧连接过厅。不要在此字段推测镜头左右或画面内外。未见明确墙线的开放交界不能补墙，不确定的结构不要断言。",
                    "landmarks 按最终 camera 填写。站在箭尾看向箭尖，front 写视线正前方可辨认的墙面、门窗或开放连通处，left 和 right 写分别位于相机左侧、右侧的结构。举例：箭头朝图纸左方时，图纸下方对应相机左侧，图纸上方对应相机右侧。地标只写简短名称，视线被墙遮挡或图上无法判断时省略对应字段。家具朝向不改变相机方向。",
                    '只返回 JSON：{"furniturePlan":[{"category":string,"count":number|null,"relativePosition":string,"orientation":string,"appearance":string}],"camera":{"start":{"x":number,"y":number},"end":{"x":number,"y":number},"origin":"manual"|"plan"|"ai"},"space":string,"landmarks":{"front":"","left":"","right":""}}。位置和朝向用图纸方位并注明和相邻家具、墙窗的关系。同类型但位置或朝向不同的家具分条记录。appearance 仅写图纸可辨认的形状或结构，如转角沙发、长方形茶几；看不清的颜色、扶手和安装方式留空。',
                    ...(input.includePerspective === true ? [
                        '在同一 JSON 加入 perspective: {"boundaries":[{"kind":"wall"|"window"|"glazing"|"door"|"open","from":{"x":number,"y":number},"to":{"x":number,"y":number}}],"furniture":[{"kind":"sofa"|"chair"|"bed"|"table"|"tv"|"low-cabinet"|"tall-cabinet"|"rug"|"other","footprint":[点,点,点,点],"facing":{"x":number,"y":number},"againstWall":boolean}]}。点是 {"x":number,"y":number}。全部坐标按整张输入图归一化。',
                        "沿可见墙体内侧记录实际线段，墙段和门、窗、落地玻璃、开放交界不得在同一位置重叠。开放交界标记 open，若还能看到更远的阳台玻璃，分别标出阳台的侧墙和外围玻璃。窗和玻璃两端在图上应与相邻墙段端点相接。禁止将房间标注框补成墙，无法辨认的结构留空。",
                        "每件家具用四边形沿顶视轮廓走一圈，保持实际占地范围、相互间距及斜摆角度。柜体、小边几和茶几分别标注，不把整面墙或地毯的宽度套给柜体或茶几。图上明确可见独立电视时才标 tv，柜体另标 low-cabinet。facing 放在轮廓之外，从家具中心指向该点代表家具正面。沙发和椅使用座面朝向的目标点，床使用床尾外侧的点。只有确实能辨认出靠背或床头贴实际墙段时才填 againstWall:true。方向无法辨认时省略 facing。不添加图纸上未画出的家具。结构不足时返回 perspective:null。",
                    ] : []),
                ].join("\n\n");
                const payload = await callAiChat(config, { model: config.model, temperature: 0, messages: [{ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: input.imageDataUrl, detail: "high" } }] }] }, connection.signal);
                const parsed = parseAiJsonObject(responseText(payload));
                const camera = parsed.camera && typeof parsed.camera === "object" ? parsed.camera as Record<string, unknown> : undefined;
                sendJson(res, 200, normalizeRoomLayout({
                    ...parsed,
                    camera: input.camera ?? (camera && {
                        ...camera, origin: camera.origin === "plan" ? "plan" : "ai",
                    }),
                    ...(manualFurniturePlan ? { furniturePlan: manualFurniturePlan } : {}),
                    ...(input.includePerspective === true ? { perspective: parsed.perspective ?? null, perspectiveVersion: roomPerspectiveVersion } : {}),
                }));
            } catch (error) {
                if (!connection.signal.aborted) sendJson(res, isAiTimeoutError(error) ? 504 : 502, { error: error instanceof Error ? error.message : "房间家具与机位分析失败，本次未开始生图，请重试。" });
            } finally {
                res.off("close", disconnect);
            }
        });
        server.middlewares.use("/api/ai/recognize-cad-room-furniture", async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
            if (req.method !== "POST") return next();
            if (!config.apiKey) return sendJson(res, 503, { error: "尚未配置视觉 AI 服务，无法识别 CAD 家具。" });
            const connection = new AbortController();
            const disconnect = () => connection.abort();
            res.once("close", disconnect);
            try {
                const input = await readBody<CadRoomFurnitureInput>(req);
                const hasNumbers = (value: unknown, length: number) =>
                    Array.isArray(value) && value.length === length && value.every(Number.isFinite);
                if (!input || typeof input.imageDataUrl !== "string" || !input.imageDataUrl.startsWith("data:image/png;base64,")
                    || typeof input.roomName !== "string" || typeof input.roomType !== "string"
                    || !Array.isArray(input.boundary) || input.boundary.length < 3 || input.boundary.some((point) => !hasNumbers(point, 2))
                    || !Array.isArray(input.entities) || !input.entities.length || input.entities.length > 900
                    || input.entities.some((entity) => !entity || !Number.isInteger(entity.id) || typeof entity.type !== "string"
                        || typeof entity.layer !== "string" || !hasNumbers(entity.bounds, 4)
                        || (entity.vertices !== undefined && (!Array.isArray(entity.vertices) || entity.vertices.some((point) => !hasNumbers(point, 2)))))
                    || new Set(input.entities.map(({ id }) => id)).size !== input.entities.length) {
                    return sendJson(res, 400, { error: "请提供当前房间的 CAD 局部线稿和有效编号的图元。" });
                }
                const rules = [
                    "从 CAD 顶视图中逐件识别蓝色虚线范围内的家具，并返回构成每件家具的图元编号。绿色为已有的图元关联，跳过其对应对象。黑色是原图图元，图上的棕色数字标出部分轮廓与图块在表中的编号。蓝色虚线仅指示房间范围。",
                    "图像与表格坐标一一对应，单位是图片像素，左上为原点，X 向右，Y 向下。bounds 是 [左,上,右,下]，vertices 是按图元原顺序给出的部分图元顶点。根据轮廓和坐标核对应使用的编号，尤其是散线家具的外边和座位线。只返回表中的编号。",
                    "每件家具用且仅用一条记录。家具块以自身编号为一件。线条散开的同一件家具可使用多条线、圆弧或多段线。同心的内外轮廓属于同一件。不同圆心且图中各自完整的相叠圆可分别计件，保留两件的各自轮廓。不要将一件家具拆成多个部件上报，也不要把相邻的两件家具拼成一件。",
                    "排除墙体、门窗、相机或视线符号、标注、通道和相邻房间家具。只返回能在图上辨认且能对应到实际编号的家具，类别有歧义的圆形可用圆形家具。名称只写能确认的家具用途，例如圆茶几、边几或圆凳。只在能从靠背、座面、床头等明确看出朝向时给出 front。",
                    '只返回 JSON 对象 {"furniture":[{"ids":[整数],"symbol":"sofa"|"chair"|"bed"|"table"|"round"|"cabinet","name":"中文名称","front":[dx,dy]}]}。每个编号只能使用一次。front 是由家具中心指向正面的图像坐标方向向量，可省略，不能填写位置或尺寸。',
                ].join("\n");
                const table = input.entities.map(({ id, type, layer, bounds, vertices, block }) =>
                    JSON.stringify([id, type, layer, bounds, vertices ?? null, block ?? null])).join("\n");
                const text = [
                    JSON.stringify({ roomName: input.roomName, roomType: input.roomType, boundary: input.boundary }),
                    "类别：" + JSON.stringify(cadFurnitureSymbols),
                    "每行按 [编号, 类型, 图层, bounds, vertices, 块名] 排列。",
                    table,
                ].join("\n");
                const payload = await callAiChat(config, { model: config.model, temperature: 0, messages: [
                    { role: "system", content: rules },
                    { role: "user", content: [{ type: "text", text }, { type: "image_url", image_url: { url: input.imageDataUrl, detail: "high" } }] },
                ] }, connection.signal);
                sendJson(res, 200, normalizeCadFurniture(responseText(payload), input));
            } catch (error) {
                if (!connection.signal.aborted) sendJson(res, isAiTimeoutError(error) ? 504 : 502,
                    { error: error instanceof Error ? error.message : "CAD 家具识别失败，请稍后重试。" });
            } finally {
                res.off("close", disconnect);
            }
        });
        server.middlewares.use("/api/ai/match-room-furniture", async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
            if (req.method !== "POST") return next();
            if (!config.apiKey) return sendJson(res, 503, { error: "尚未配置用于家具匹配的视觉 AI。" });
            try {
                const input = await readBody<FurnitureMatchRequest>(req);
                const isImage = (value: unknown) => typeof value === "string" && value.startsWith("data:image/");
                if (!input || typeof input.requirements !== "string"
                    || !Array.isArray(input.furniture) || !input.furniture.length
                    || !input.furniture.every((item) => item && Number.isInteger(item.slot) && typeof item.category === "string")
                    || !Array.isArray(input.images) || !input.images.length
                    || !input.images.every((image) => image && isImage(image.dataUrl) && Array.isArray(image.products) && image.products.length
                        && image.products.every((item) => item && typeof item.id === "string" && typeof item.description === "string"
                            && (item.category === undefined || typeof item.category === "string")
                            && (item.slots === undefined || (Array.isArray(item.slots) && item.slots.every(Number.isInteger)))))
                    || (input.floorPlan !== undefined && !isImage(input.floorPlan))) {
                    return sendJson(res, 400, { error: "请提供家具清单和有效的参考图片。" });
                }
                const rules = [
                    "逐条把户型家具与提供的实物图配对。户型决定家具类别、轮廓占位、位置和朝向。参考图决定款式、颜色、材质、扶手、柜脚等外观，忽略照片中的背景与道具。明确的用户外观要求必须满足。",
                    "先检查具体品类和形状。直排与转角沙发、边几与茶几、落地与悬挂电视柜不能互换。看不清安装方式或有几个候选且无法确定时返回 missing。用户已选了同类但关键特征有明确冲突时返回 conflict 并简短说明。无需凑数、发明商品或推断尺寸。只在图片可辨认且能明确对应时返回 matched。",
                    "每项必须返回一条，不改清单。商品的 category 字段来自家具目录，可用于确认品类；仍要检查是否符合该条目的外观要求。只允许返回给定的 id。带 slots 的候选只能用于这些条目。同张图只有在布局明确使用同款时才能匹配多项。detail 在 matched 时简述图中可确认且需要保留的外观特征，其他状态简述原因。",
                    '只返回 JSON：{"matches":[{"slot":number,"status":"matched"|"missing"|"conflict","id":string,"detail":string}]}。非 matched 可省略 id。',
                ].join("\n");
                const image = (url: string) => ({ type: "image_url", image_url: { url, detail: "high" } });
                const content = [
                    { type: "text", text: JSON.stringify({ requirements: input.requirements, furniture: input.furniture }) },
                    ...(input.floorPlan ? [{ type: "text", text: "带目标房间标注的户型参考" }, image(input.floorPlan)] : []),
                    ...input.images.flatMap(({ products, dataUrl }) => [{ type: "text", text: JSON.stringify(products) }, image(dataUrl)]),
                ];
                const payload = await callAiChat(config, { model: config.model, temperature: 0, messages: [
                    { role: "system", content: rules }, { role: "user", content },
                ] });
                const parsed = parseAiJsonObject(responseText(payload));
                sendJson(res, 200, { matches: parseFurnitureMatches(parsed, input) });
            } catch (error) {
                sendJson(res, 502, { error: error instanceof Error ? error.message : "家具匹配失败，请重试。" });
            }
        });
    };
    return { name: "canvas-room-detection", configureServer: install, configurePreviewServer: install };
}
