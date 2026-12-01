import { useState } from "react";
import { Checkbox, Input, Modal, Select } from "antd";
import { MapPin } from "lucide-react";
import type { CanvasTheme } from "@infinite-canvas/core/canvas-theme";
import type { InteriorRoomSuggestion } from "./interior-room-detection-ai";
import { roomLabelPoint } from "./room-location";

export type ReviewedRoomSuggestion = InteriorRoomSuggestion & { updateRoomId?: string };
type Props = { suggestions: InteriorRoomSuggestion[]; existingRooms: Array<{ id: string; name: string; canUpdate: boolean }>; floorPlan: { url: string; width: number; height: number }; theme: CanvasTheme; onConfirm: (rooms: ReviewedRoomSuggestion[]) => void; onCancel: () => void };
const roomTypes = ["客厅", "卧室", "餐厨", "书房", "卫生间", "阳台", "玄关", "其他"];

export function InteriorRoomDetectionDialog({ suggestions, existingRooms, floorPlan, theme, onConfirm, onCancel }: Props) {
    const [rooms, setRooms] = useState(() => suggestions.map((room) => {
        const matches = existingRooms.filter(({ name }) => name.trim() === room.name.trim());
        const updateRoomId = matches.length === 1 && matches[0].canUpdate && room.points ? matches[0].id : undefined;
        return { ...room, updateRoomId, selected: matches.length === 0 };
    }));
    const selected = rooms.filter((room) => room.selected && room.name.trim()).map(({ selected: _selected, name, ...room }) => ({ ...room, name: name.trim() }));
    return <Modal className="canvas-demo-modal canvas-overlay-modal" open title={<span className="canvas-demo-modal__title"><MapPin className="size-4" />识别到的房间</span>} okText={`应用 ${selected.length} 项`} cancelText="取消" okButtonProps={{ disabled: !selected.length }} onCancel={onCancel} onOk={() => onConfirm(selected)}>
        <p className="mb-3 text-sm" style={{ color: theme.node.muted }}>可修改新房间的名称和类型。勾选「更新房间轮廓」可补齐同名房间的位置，或替换上次的 AI 轮廓。</p>
        <div className="relative mx-auto mb-4 w-full max-w-[520px] overflow-hidden border" style={{ aspectRatio: `${floorPlan.width} / ${floorPlan.height}`, borderColor: theme.toolbar.border }}>
            <img src={floorPlan.url} alt="户型图与 AI 房间位置标注" className="absolute inset-0 size-full" />
            <svg className="absolute inset-0 size-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="AI 估计的房间范围和名称">
                {rooms.map((room, index) => {
                    if (!room.points) return null;
                    const label = roomLabelPoint(room.points);
                    return <g key={index} opacity={room.selected ? 1 : 0.42}>
                        <polygon points={room.points.map(({ x, y }) => `${x},${y}`).join(" ")} fill="rgba(37,99,235,0.16)" stroke="#2563eb" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                        <text x={label.x} y={label.y} textAnchor="middle" dominantBaseline="central" fill="#ffffff" stroke="#1e40af" strokeWidth={0.007} paintOrder="stroke" fontSize={0.025} fontWeight={600}>{room.name}</text>
                    </g>;
                })}
            </svg>
        </div>
        <div className="space-y-2">
            {rooms.map((room, index) => <div key={`room-suggestion-${index}`} className="grid grid-cols-[20px_minmax(0,1fr)_110px] items-start gap-2 border-b pb-2" style={{ borderColor: theme.toolbar.border }}>
                <Checkbox checked={room.selected} aria-label={`选择${room.name}`} onChange={(event) => setRooms((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, selected: event.target.checked } : item))} />
                <div className="min-w-0">
                    <Input size="small" aria-label={`房间${index + 1}名称`} value={room.name} disabled={Boolean(room.updateRoomId)} onChange={(event) => setRooms((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item))} />
                    {room.updateRoomId || !room.points ? <span className="text-xs" style={{ color: theme.node.muted }}>{room.updateRoomId ? "更新房间轮廓" : "待手动框选"}</span> : null}
                </div>
                <Select size="small" aria-label={`房间${index + 1}类型`} value={room.type} disabled={Boolean(room.updateRoomId)} options={roomTypes.map((type) => ({ label: type, value: type }))} onChange={(type) => setRooms((items) => items.map((item, itemIndex) => itemIndex === index ? { ...item, type } : item))} />
            </div>)}
        </div>
    </Modal>;
}
