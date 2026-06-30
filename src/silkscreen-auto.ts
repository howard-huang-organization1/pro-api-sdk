/**
 * 丝印自动调整引擎 — 诊断版
 * 先输出诊断确认图元类型，再执行调整
 */

const STORAGE_KEY_FONT_SIZE = 'silkscreen.fontSize';
const STORAGE_KEY_LINE_WIDTH = 'silkscreen.lineWidth';
const STORAGE_KEY_CLEARANCE = 'silkscreen.clearance';
const DEFAULT_FONT_SIZE = 40;
const DEFAULT_LINE_WIDTH = 6;
const DEFAULT_CLEARANCE = 30;
const OBSTACLE_CLEARANCE = 2;
const BODY_MARGIN = 14;
const CHAR_WIDTH_RATIO = 0.65;
const MIN_FONT_SIZE = 24;
const MAX_FONT_SIZE = 100;
const MIN_LINE_WIDTH = 3;
const MAX_LINE_WIDTH = 20;
const SILK_LAYER_MAP: Record<number, number> = { 1: 3, 2: 4 };

interface BBox { minX: number; minY: number; maxX: number; maxY: number }
interface LocalOffset { dx: number; dy: number }
interface ComponentInfo {
	primitiveId: string;
	designator: string;
	layer: number;
	cx: number;
	cy: number;
	rotation: number;
	bodyWidth: number;
	bodyHeight: number;
	worldBBox: BBox;
}

// ===== 设置缓存 =====
let _fontSizeCache: number | null = null;
let _lineWidthCache: number | null = null;
let _clearanceCache: number | null = null;

function getFontSizeSetting(): number {
	try {
		const val = eda.sys_Storage.getExtensionUserConfig(STORAGE_KEY_FONT_SIZE);
		const num = Number(val);
		if (!Number.isNaN(num)) {
			_fontSizeCache = num;
			return num;
		}
	}
	catch { /* */ }
	return _fontSizeCache ?? DEFAULT_FONT_SIZE;
}

function getLineWidthSetting(): number {
	try {
		const val = eda.sys_Storage.getExtensionUserConfig(STORAGE_KEY_LINE_WIDTH);
		const num = Number(val);
		if (!Number.isNaN(num)) {
			_lineWidthCache = num;
			return num;
		}
	}
	catch { /* */ }
	return _lineWidthCache ?? DEFAULT_LINE_WIDTH;
}

function getClearanceSetting(): number {
	try {
		const val = eda.sys_Storage.getExtensionUserConfig(STORAGE_KEY_CLEARANCE);
		const num = Number(val);
		if (!Number.isNaN(num)) {
			_clearanceCache = num;
			return num;
		}
	}
	catch { /* */ }
	return _clearanceCache ?? DEFAULT_CLEARANCE;
}

async function saveSetting(key: string, value: number): Promise<boolean> {
	try {
		return await eda.sys_Storage.setExtensionUserConfig(key, value);
	}
	catch {
		return false;
	}
}

// ===== 数学工具 =====
function normalizeAngle(a: number): number {
	let r = a % 360;
	if (r < 0)
		r += 360;
	return r;
}
function toRadians(d: number): number {
	return (d * Math.PI) / 180;
}
function rotateOffset(o: LocalOffset, rot: number): LocalOffset {
	if (rot === 0)
		return o;
	const r = toRadians(rot);
	return {
		dx: o.dx * Math.cos(r) - o.dy * Math.sin(r),
		dy: o.dx * Math.sin(r) + o.dy * Math.cos(r),
	};
}
function estimateTextBBox(cx: number, cy: number, text: string, fontSize: number, alignMode: number): BBox {
	const tw = text.length * fontSize * CHAR_WIDTH_RATIO;
	const th = fontSize;
	const hw = tw / 2;
	switch (alignMode) {
		case 6: return { minX: cx - hw, minY: cy - th, maxX: cx + hw, maxY: cy };
		case 4: return { minX: cx - hw, minY: cy, maxX: cx + hw, maxY: cy + th };
		default: return { minX: cx - hw, minY: cy - th / 2, maxX: cx + hw, maxY: cy + th / 2 };
	}
}
function bboxesOverlap(a: BBox, b: BBox, c: number = 0): boolean {
	return !(a.maxX + c < b.minX || a.minX - c > b.maxX || a.maxY + c < b.minY || a.minY - c > b.maxY);
}
function collidesWithAny(bbox: BBox, obs: BBox[], clr: number): boolean {
	for (const o of obs) {
		if (bboxesOverlap(bbox, o, clr))
			return true;
	}
	return false;
}
function inflateBBox(b: BBox, m: number): BBox {
	return { minX: b.minX - m, minY: b.minY - m, maxX: b.maxX + m, maxY: b.maxY + m };
}

function isValidDesignator(text: string): boolean {
	return /^[A-Z]+\d+[A-Za-z]?(?:-\d+)?$/.test(text.trim());
}

// ===== 器件收集 =====
async function getComponentWorldBBox(comp: any): Promise<BBox | null> {
	try {
		const b = await eda.pcb_Primitive.getPrimitivesBBox([comp.getState_PrimitiveId()]);
		return b ?? null;
	}
	catch {
		return null;
	}
}
async function getLocalBodyExtent(comp: any): Promise<{ w: number; h: number } | null> {
	try {
		const wb = await getComponentWorldBBox(comp);
		if (!wb)
			return null;
		const cx = comp.getState_X();
		const cy = comp.getState_Y();
		const rad = -toRadians(comp.getState_Rotation());
		const corners = [
			{ x: wb.minX, y: wb.minY },
			{ x: wb.maxX, y: wb.minY },
			{ x: wb.maxX, y: wb.maxY },
			{ x: wb.minX, y: wb.maxY },
		];
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const c of corners) {
			const dx = c.x - cx;
			const dy = c.y - cy;
			const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
			const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
			if (lx < minX)
				minX = lx;
			if (lx > maxX)
				maxX = lx;
			if (ly < minY)
				minY = ly;
			if (ly > maxY)
				maxY = ly;
		}
		return { w: Math.abs(maxX - minX), h: Math.abs(maxY - minY) };
	}
	catch {
		return null;
	}
}

async function collectComponents(): Promise<ComponentInfo[]> {
	const r: ComponentInfo[] = [];
	for (const layer of [1, 2] as const) {
		const comps = await eda.pcb_PrimitiveComponent.getAll(layer);
		if (!comps || comps.length === 0)
			continue;
		for (const comp of comps) {
			const d = comp.getState_Designator();
			if (!d || d.trim() === '')
				continue;
			const cx = comp.getState_X();
			const cy = comp.getState_Y();
			const ext = await getLocalBodyExtent(comp);
			let bw: number;
			let bh: number;
			let wb: BBox | null = null;
			if (ext && ext.w > 0 && ext.h > 0) {
				bw = ext.w;
				bh = ext.h;
				wb = await getComponentWorldBBox(comp);
			}
			if (!wb) {
				bw = bw ?? 80;
				bh = bh ?? 80;
				wb = {
					minX: cx - bw / 2,
					minY: cy - bh / 2,
					maxX: cx + bw / 2,
					maxY: cy + bh / 2,
				};
			}
			r.push({
				primitiveId: comp.getState_PrimitiveId(),
				designator: d.trim(),
				layer,
				cx,
				cy,
				rotation: comp.getState_Rotation(),
				bodyWidth: bw,
				bodyHeight: bh,
				worldBBox: wb,
			});
		}
	}
	return r;
}

// ===== 诊断 =====
async function runDiagnostic(components: ComponentInfo[]): Promise<string> {
	const compSet = new Set(components.map(c => c.designator));
	const lines: string[] = [];
	lines.push(`器件共${components.length}个: ${components.map(c => c.designator).join(', ')}`);

	for (const silkLayer of [3, 4] as const) {
		const name = silkLayer === 3 ? '顶层丝印' : '底层丝印';
		const strs = await eda.pcb_PrimitiveString.getAll(silkLayer);
		const strCnt = strs?.length ?? 0;
		const strDesignators = strs?.filter(s => isValidDesignator(s.getState_Text())) ?? [];
		lines.push(`${name} String: ${strCnt}个, 位号${strDesignators.length} [${strDesignators.map(s => s.getState_Text()).join(',')}]`);

		const allAttrs = await eda.pcb_PrimitiveAttribute.getAll();
		const attrCnt = allAttrs?.length ?? 0;
		const onLayer = allAttrs?.filter(a => a.getState_Layer() === silkLayer) ?? [];
		const attrDesignators = onLayer.filter((a) => {
			const v = a.getState_Value();
			return v && compSet.has(v);
		});
		lines.push(`${name} Attribute: ${attrCnt}个(全局), ${onLayer.length}个(该层), 位号${attrDesignators.length} [${attrDesignators.map(a => a.getState_Value()).join(',')}]`);
	}

	for (const comp of components.slice(0, 5)) {
		try {
			const attrs = await eda.pcb_PrimitiveAttribute.getAll(comp.primitiveId);
			if (attrs && attrs.length > 0) {
				const ks = attrs.map(a => a.getState_Key()).join('|');
				const vs = attrs.map(a => a.getState_Value()).join('|');
				lines.push(`${comp.designator} attr: [${ks}] = [${vs}]`);
			}
			else {
				lines.push(`${comp.designator} attr: 无`);
			}
		}
		catch {
			lines.push(`${comp.designator} attr: err`);
		}
	}

	return lines.join('\n');
}

// ===== 位号查找 =====
async function findDesignatorMap(): Promise<Map<string, { id: string; isAttr: boolean }>> {
	const map = new Map<string, { id: string; isAttr: boolean }>();
	for (const silkLayer of [3, 4] as const) {
		const strs = await eda.pcb_PrimitiveString.getAll(silkLayer);
		if (strs) {
			for (const s of strs) {
				const t = s.getState_Text();
				if (isValidDesignator(t) && !map.has(t))
					map.set(t, { id: s.getState_PrimitiveId(), isAttr: false });
			}
		}
	}
	const allAttrs = await eda.pcb_PrimitiveAttribute.getAll();
	if (allAttrs) {
		for (const a of allAttrs) {
			const v = a.getState_Value();
			const l = a.getState_Layer();
			if (v && (l === 3 || l === 4) && isValidDesignator(v) && !map.has(v))
				map.set(v, { id: a.getState_PrimitiveId(), isAttr: true });
		}
	}
	return map;
}

async function collectDesignatorBBoxes(): Promise<BBox[]> {
	const r: BBox[] = [];
	for (const silkLayer of [3, 4]) {
		const strs = await eda.pcb_PrimitiveString.getAll(silkLayer);
		if (strs) {
			for (const s of strs) {
				if (isValidDesignator(s.getState_Text())) {
					r.push(estimateTextBBox(
						s.getState_X(),
						s.getState_Y(),
						s.getState_Text(),
						s.getState_FontSize(),
						s.getState_AlignMode(),
					));
				}
			}
		}
	}
	return r;
}

// ===== 放置搜索 =====
function findBestPlacement(
	comp: ComponentInfo,
	designator: string,
	fontSize: number,
	clearance: number,
	obstacles: BBox[],
): { x: number; y: number; alignMode: number; textBBox: BBox } | null {
	const { cx, cy, rotation, bodyWidth, bodyHeight } = comp;
	const normRot = normalizeAngle(rotation);
	const hw = bodyWidth / 2 + BODY_MARGIN;
	const hh = bodyHeight / 2 + BODY_MARGIN;
	const tw = designator.length * fontSize * CHAR_WIDTH_RATIO;
	const htw = tw / 2;
	const dirs = [
		// 上方: CENTER_BOTTOM，文字底部 = 器件顶边 - clearance
		{ dx: 0, dy: -1, a: 6 },
		// 下方: CENTER_TOP，文字顶部 = 器件底边 + clearance
		{ dx: 0, dy: 1, a: 4 },
		// 左侧: CENTER，文字右边 = 器件左边 - clearance
		{ dx: -1, dy: 0, a: 5 },
		// 右侧: CENTER，文字左边 = 器件右边 + clearance
		{ dx: 1, dy: 0, a: 5 },
	];
	for (const d of dirs) {
		let offX: number;
		let offY: number;
		if (d.dy === -1) {
			// 上方: CENTER_BOTTOM, 文字底部在器件顶边 - clearance
			offX = 0;
			offY = -(hh + clearance);
		}
		else if (d.dy === 1) {
			// 下方: CENTER_TOP, 文字顶部在器件底边 + clearance
			offX = 0;
			offY = hh + clearance;
		}
		else if (d.dx === -1) {
			// 左侧: 文字右边在器件左边 - clearance
			offX = -(hw + clearance + htw);
			offY = 0;
		}
		else {
			// 右侧: 文字左边在器件右边 + clearance
			offX = hw + clearance + htw;
			offY = 0;
		}
		const wo = rotateOffset({ dx: offX, dy: offY }, normRot);
		const wx = cx + wo.dx;
		const wy = cy + wo.dy;
		const tb = estimateTextBBox(wx, wy, designator, fontSize, d.a);
		if (!collidesWithAny(tb, obstacles, OBSTACLE_CLEARANCE))
			return { x: Math.round(wx), y: Math.round(wy), alignMode: d.a, textBBox: tb };
	}
	return null;
}

async function modifyDesignator(
	id: string,
	isAttr: boolean,
	silkLayer: number,
	x: number,
	y: number,
	designator: string,
	fontSize: number,
	lineWidth: number,
	alignMode: number,
	mirror: boolean,
): Promise<boolean> {
	try {
		const primitive = isAttr
			? await eda.pcb_PrimitiveAttribute.get(id)
			: await eda.pcb_PrimitiveString.get(id);
		if (!primitive)
			return false;
		primitive.setState_Layer(silkLayer);
		primitive.setState_X(x);
		primitive.setState_Y(y);
		if (isAttr)
			(primitive as any).setState_Value?.(designator);
		else
			(primitive as any).setState_Text?.(designator);
		primitive.setState_FontSize(fontSize);
		primitive.setState_LineWidth(lineWidth);
		primitive.setState_AlignMode(alignMode);
		primitive.setState_Mirror(mirror);
		primitive.setState_Rotation(0);
		await primitive.done();
		return true;
	}
	catch {
		return false;
	}
}

// ===== 公共接口 =====
export interface SilkscreenResult {
	components: number;
	placed: number;
	updated?: number;
	allDesignators: string[];
	placedDesignators: string[];
	missingDesignators: string[];
	diagnostic: string;
	errors: string[];
}

export async function autoSilkscreenFull(opts?: { clearance?: number; fontSize?: number; lineWidth?: number }): Promise<SilkscreenResult> {
	const errors: string[] = [];
	let updatedCount = 0;
	let componentCount = 0;
	const allDesignators: string[] = [];
	const placedDesignators: string[] = [];
	const missingDesignators: string[] = [];
	let diagnostic = '';

	try {
		const clearance = opts?.clearance ?? getClearanceSetting();
		const fontSize = opts?.fontSize ?? getFontSizeSetting();
		const lineWidth = opts?.lineWidth ?? getLineWidthSetting();
		const components = await collectComponents();
		componentCount = components.length;
		for (const c of components)
			allDesignators.push(c.designator);

		if (componentCount === 0) {
			return {
				components: 0,
				placed: 0,
				allDesignators: [],
				placedDesignators: [],
				missingDesignators: [],
				diagnostic: '无器件',
				errors: [],
			};
		}

		diagnostic = await runDiagnostic(components);

		const designatorMap = await findDesignatorMap();
		const existingBBoxes = await collectDesignatorBBoxes();
		const obstacles: BBox[] = components.map(c => inflateBBox(c.worldBBox, clearance + BODY_MARGIN));
		const placedBBoxes: BBox[] = [...existingBBoxes];

		for (let i = 0; i < components.length; i++) {
			const comp = components[i];
			try {
				const existing = designatorMap.get(comp.designator);
				if (!existing) {
					missingDesignators.push(comp.designator);
					errors.push(`${comp.designator}: 未找到`);
					continue;
				}
				const placement = findBestPlacement(
					comp,
					comp.designator,
					fontSize,
					clearance,
					[...obstacles.filter((_, j) => j !== i), ...placedBBoxes],
				);
				if (!placement) {
					errors.push(`${comp.designator}: 无位置`);
					continue;
				}
				const ok = await modifyDesignator(
					existing.id,
					existing.isAttr,
					SILK_LAYER_MAP[comp.layer]!,
					placement.x,
					placement.y,
					comp.designator,
					fontSize,
					lineWidth,
					placement.alignMode,
					comp.layer === 2,
				);
				if (ok) {
					updatedCount++;
					placedDesignators.push(comp.designator);
					placedBBoxes.push(placement.textBBox);
				}
				else {
					errors.push(`${comp.designator}: 修改失败`);
				}
			}
			catch (e: any) {
				errors.push(`${comp.designator}: ${e?.message || String(e)}`);
			}
		}
		await eda.pcb_Document.save();
	}
	catch (e: any) {
		errors.push(`全局: ${e?.message || String(e)}`);
	}

	return {
		components: componentCount,
		placed: updatedCount,
		updated: updatedCount,
		allDesignators,
		placedDesignators,
		missingDesignators,
		diagnostic,
		errors,
	};
}

export async function autoSilkscreenUpdate(): Promise<SilkscreenResult> {
	return await autoSilkscreenFull();
}

// ===== 设置导出 =====
export function getCurrentFontSize(): number {
	return getFontSizeSetting();
}
export function getCurrentLineWidth(): number {
	return getLineWidthSetting();
}

export function getCurrentClearance(): number {
	return getClearanceSetting();
}
export async function setFontSize(size: number): Promise<boolean> {
	_fontSizeCache = size;
	const saved = await saveSetting(STORAGE_KEY_FONT_SIZE, size);
	await applyFontSizeToAll(size);
	return saved;
}

export async function setLineWidth(w: number): Promise<boolean> {
	_lineWidthCache = w;
	const saved = await saveSetting(STORAGE_KEY_LINE_WIDTH, w);
	await applyLineWidthToAll(w);
	return saved;
}

export async function setClearance(c: number): Promise<boolean> {
	_clearanceCache = c;
	return await saveSetting(STORAGE_KEY_CLEARANCE, c);
}

async function applyFontSizeToAll(size: number): Promise<void> {
	const allAttrs = await eda.pcb_PrimitiveAttribute.getAll();
	if (!allAttrs)
		return;
	for (const a of allAttrs) {
		const v = a.getState_Value();
		if (!v || !isValidDesignator(v))
			continue;
		try {
			a.setState_FontSize(size);
			await a.done();
		}
		catch { /* skip */ }
	}
}

async function applyLineWidthToAll(w: number): Promise<void> {
	const allAttrs = await eda.pcb_PrimitiveAttribute.getAll();
	if (!allAttrs)
		return;
	for (const a of allAttrs) {
		const v = a.getState_Value();
		if (!v || !isValidDesignator(v))
			continue;
		try {
			a.setState_LineWidth(w);
			await a.done();
		}
		catch { /* skip */ }
	}
}

export { MAX_FONT_SIZE, MAX_LINE_WIDTH, MIN_FONT_SIZE, MIN_LINE_WIDTH };
