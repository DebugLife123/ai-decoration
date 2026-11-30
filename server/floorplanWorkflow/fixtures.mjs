export const analysis = {
  supported: true, reason: '清晰的单层住宅平面布置图。', summary: '两室功能示例：公共区由客厅与餐厅开放连通，卧室位于图纸左侧。',
  rooms: [
    { id: 'living', name: '客厅', position: '图纸右下侧', walls: ['右侧为连续墙面'], doors: ['下侧入户门'], windows: ['右侧一处窗户'], uncertain: [] },
    { id: 'dining', name: '餐厅', position: '客厅上侧', walls: ['上侧连续墙面'], doors: [], windows: [], uncertain: [] },
    { id: 'bedroom', name: '主卧', position: '图纸左侧', walls: ['与公共区由实体墙分隔'], doors: ['右侧房门连接客厅'], windows: ['左侧窗户'], uncertain: ['窗户具体尺寸无法确认'] },
  ],
  connections: [{ from: 'living', to: 'dining', kind: 'open', evidence: '两区域之间无隔墙' }, { from: 'living', to: 'bedroom', kind: 'door', evidence: '存在门洞与分隔墙' }],
  uncertainties: ['图纸未标明层高'],
};
export const design = {
  theme: '暖白与原木的松弛之家', concept: '以温暖木色和低饱和米白建立统一基调，保留原始空间关系。',
  palette: [{ name: '暖白', color: '#F3EFE7' }, { name: '原木', color: '#B4926C' }, { name: '暖灰', color: '#AAA59B' }],
  floor: '全屋建议采用浅原木色地板，以连续材质连接公共区域。', wall: '墙面建议使用暖白色哑光饰面。', lighting: '采用柔和暖光与局部任务照明，避免过强对比。', furniture: '选择简洁木质家具与米色织物。',
  spaces: [
    { id: 'public', name: '客餐厅', roomIds: ['living', 'dining'], idea: '开放式公共区保留连续动线，沙发与餐桌形成自然分区。', camera: { position: '客厅靠下侧入户门处', lookAt: '朝图纸上侧餐厅方向', visibleElements: ['客餐厅连续空间', '右侧窗户'], hiddenElements: ['卧室内部被墙体遮挡'] } },
    { id: 'private', name: '主卧', roomIds: ['bedroom'], idea: '以低饱和材质和简洁家具营造安静睡眠空间。', camera: { position: '卧室右侧房门内', lookAt: '朝图纸左侧窗户方向', visibleElements: ['左侧窗户'], hiddenElements: ['客厅内部'] } },
  ],
};
export const makeReview = (status = 'pass') => ({
  visibleDescription: '效果图可见暖白墙面、浅木色地板以及简洁家具。',
  structure: { status: 'pass', reason: '可见墙体与计划视角一致。' }, openings: { status, reason: status === 'uncertain' ? '窗户被遮挡，无法可靠判断位置。' : status === 'fail' ? '图中新增了一处没有图纸依据的窗户。' : '可见开口与原图相符。' },
  relations: { status: 'pass', reason: '未穿透墙体展示独立空间。' }, style: { status: 'pass', reason: '暖白与原木材质符合统一规范。' }, correction: status === 'fail' ? '移除无原图依据的额外窗户。' : '',
});
export const makeReport = (ids = ['public', 'private']) => ({ title: '温暖有序的家', introduction: '围绕原始户型的空间关系，以暖白与原木组织全屋设计。公共区域保持开放连通，卧室延续统一材质，形成安静的居住氛围。', materialNotes: ['浅原木地板与暖白墙面搭配，形成温和背景。', '家具建议采用木质框架与米色织物，保持触感和色彩一致。'], spaces: ids.map(spaceId => ({ spaceId, description: spaceId === 'public' ? '客餐厅以连续浅木色地面组织公共空间，家具保持清晰通道。暖白墙面与木质桌椅构成统一表达。' : '主卧延续全屋浅木色与暖白基调，以简洁床体和柔和灯光营造安静氛围。' })), limitations: ['效果图用于方案沟通，门窗尺寸和具体施工条件需要现场核对。'] });
export const tinyImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jO3sAAAAASUVORK5CYII=';

