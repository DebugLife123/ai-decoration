import { memo, useState } from "react";
import { Button, Modal, Select } from "antd";
import { Expand, MapPin } from "lucide-react";
import type { CanvasImageAsset } from "@infinite-canvas/core";
import type { CanvasTheme } from "@infinite-canvas/core/canvas-theme";
import { RoomCameraOverlay, type RoomLocationMode } from "./room-location-dialog";
import { roomLabelPoint, type RoomCamera, type RoomLocationAnnotation } from "./room-location";

import type { RoomFrame } from "./room-camera-frame";

type Props = {
    frame: RoomFrame;
    floorPlan: CanvasImageAsset;
    annotations: Array<RoomLocationAnnotation & { id: string }>;
    activeRoomId?: string;
    camera?: RoomCamera;
    theme: CanvasTheme;
    busy: boolean;
    getCamera: (id: string) => RoomCamera | undefined;
    onEditRoom: (id: string, mode: RoomLocationMode) => void;
};

export const FloorPlanPreview = memo(function FloorPlanPreview({ frame, floorPlan, annotations, activeRoomId, camera, theme, busy, getCamera, onEditRoom }: Props) {
    const [open, setOpen] = useState(false);
    const [selectedRoomId, setSelectedRoomId] = useState<string>();
    const selectedRoom = annotations.find(({ id }) => id === selectedRoomId);
    const selectedCamera = selectedRoom ? getCamera(selectedRoom.id) : undefined;
    const title = `户型标注 · ${annotations.length} 个房间`;
    const ratio = floorPlan.width / floorPlan.height;
    const renderPlan = (large = false) => <span className="relative mx-auto block w-full overflow-hidden" style={{
        aspectRatio: ratio,
        ...(large ? { maxWidth: `calc(max(0px, 100dvh - 190px) * ${ratio})` } : {}),
    }}>
        <img src={floorPlan.url} alt="当前户型图" decoding="async" draggable={false} className="absolute inset-0 size-full" />
        <svg className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="房间位置边界">
            {annotations.map(({ id, location }) => <polygon
                key={id} points={location.points.map(({ x, y }) => `${x},${y}`).join(" ")}
                fill={location.origin === "ai" ? "rgba(14,165,233,0.05)" : "rgba(14,165,233,0.09)"}
                stroke={location.origin === "ai" ? "#0e7490" : "#0891b2"}
                strokeWidth={large ? 2.5 : 2} strokeDasharray={location.origin === "ai" ? "5 4" : undefined} vectorEffect="non-scaling-stroke"
            />)}
        </svg>
        {annotations.map(({ id, name, location }) => {
            const label = roomLabelPoint(location.points);
            const active = id === (large ? selectedRoom?.id : activeRoomId);
            const Label = large ? "button" : "span";
            return <Label key={id} {...(large ? { type: "button" as const, "aria-pressed": active, onClick: () => setSelectedRoomId(id) } : {})}
                className={`absolute -translate-x-1/2 -translate-y-1/2 truncate rounded px-1.5 py-0.5 font-medium text-white ${large ? "cursor-pointer hover:brightness-110" : "pointer-events-none"}`} style={{
                left: `${label.x * 100}%`, top: `${label.y * 100}%`,
                maxWidth: large ? 240 : 150, fontSize: large ? 13 : 10, lineHeight: 1.4,
                background: active ? "#2563eb" : "#0e7490", outline: active ? "1px solid white" : undefined,
            }}>{name || "未命名房间"}</Label>;
        })}
        <RoomCameraOverlay frame={frame} camera={large ? selectedCamera : camera} width={floorPlan.width} height={floorPlan.height} />
    </span>;
    return <>
        <div className="absolute left-3 top-3 z-30 w-[min(280px,calc(100%-24px))] overflow-hidden rounded-md border shadow-lg" style={{ borderColor: theme.toolbar.border, background: theme.toolbar.panel }}>
            <button type="button" className="block w-full cursor-zoom-in text-left" aria-label="放大户型标注预览" onClick={() => { setSelectedRoomId(activeRoomId); setOpen(true); }}>
                <span className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] font-medium"><span className="truncate">{title}</span><Expand className="size-3.5 shrink-0" /></span>
                {renderPlan()}
            </button>
        </div>
        <Modal className="canvas-demo-modal canvas-overlay-modal" open={open} centered title={<span className="canvas-demo-modal__title"><MapPin className="size-4" />{title}</span>} footer={null} width="min(1100px, 92vw)" onCancel={() => setOpen(false)}>
            {annotations.length ? <div className="mb-2 flex flex-wrap items-center gap-2">
                <Select size="small" className="min-w-32" aria-label="选择要调整的房间" placeholder="选择房间" value={selectedRoom?.id} onChange={setSelectedRoomId} options={annotations.map(({ id, name }, index) => ({
                    value: id, label: annotations.some((other) => other.id !== id && other.name === name) ? `${name}（第 ${index + 1} 项）` : name || "未命名房间",
                }))} />
                <Button type="text" size="small" disabled={busy || !selectedRoom} onClick={() => { if (selectedRoom) { setOpen(false); onEditRoom(selectedRoom.id, "polygon"); } }}>调整房间轮廓</Button>
                <Button type="text" size="small" disabled={busy || !selectedRoom} onClick={() => { if (selectedRoom) { setOpen(false); onEditRoom(selectedRoom.id, "camera"); } }}>手动画拍摄箭头</Button>
            </div> : null}
            {renderPlan(true)}
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]" style={{ color: theme.node.muted }}>
                <span>实线为手动或 CAD 定位，虚线为 AI 定位</span>
                {selectedCamera ? <span>箭头标示所选房间的拍摄方向</span> : null}
            </div>
        </Modal>
    </>;
});
