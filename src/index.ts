/**
 * 丝印自动调整 - 入口
 */
import type { SilkscreenResult } from './silkscreen-auto';
import * as extensionConfig from '../extension.json';
import {
	autoSilkscreenFull,
	getCurrentClearance,
	getCurrentFontSize,
	getCurrentLineWidth,
	MAX_FONT_SIZE,
	MAX_LINE_WIDTH,
	MIN_FONT_SIZE,
	MIN_LINE_WIDTH,
	setClearance,
	setFontSize,
	setLineWidth,
} from './silkscreen-auto';

// eslint-disable-next-line unused-imports/no-unused-vars
export function activate(status?: 'onStartupFinished', arg?: string): void {}

export function about(): void {
	eda.sys_Dialog.showInformationMessage(`丝印自动调整 v${extensionConfig.version}`, '关于');
}

function formatDesignatorList(list: string[], maxShow: number = 30): string {
	if (list.length === 0)
		return '（无）';
	if (list.length <= maxShow)
		return list.join(', ');
	return `${list.slice(0, maxShow).join(', ')} ... +${list.length - maxShow}`;
}

function showResult(result: SilkscreenResult): void {
	let msg = `=== 诊断信息 ===\n${result.diagnostic}`;
	msg += `\n\n=== 结果 ===\n共 ${result.components} 个器件, 已调整 ${result.placed} 个`;
	if (result.missingDesignators.length > 0)
		msg += `\n未找到位号(${result.missingDesignators.length}): ${formatDesignatorList(result.missingDesignators)}`;
	if (result.errors.length > 0) {
		msg += `\n\n错误(${result.errors.length}):`;
		for (const e of result.errors.slice(0, 8))
			msg += `\n  • ${e}`;
	}
	eda.sys_Dialog.showInformationMessage(msg, '位号调整');
}

// ===== 自动调整 =====
export async function silkscreenAutoFull(): Promise<void> {
	try {
		showResult(await autoSilkscreenFull());
	}
	catch (e: any) {
		eda.sys_Dialog.showInformationMessage(`失败: ${e?.message || String(e)}`, '错误');
	}
}

// ===== 三个参数各自独立设置 =====
export function silkscreenSetClearance(): void {
	const cur = getCurrentClearance();
	eda.sys_Dialog.showInputDialog(
		`当前: ${cur} mil | 范围: 4~60 mil\n器件边到文字边的间距`,
		undefined,
		'1.间距',
		'number',
		cur,
		{ min: 4, max: 60, step: 1 },
		async (v: any) => {
			const n = Number(v);
			if (Number.isNaN(n) || v === '' || v === undefined)
				return;
			await setClearance(n);
			showResult(await autoSilkscreenFull());
		},
	);
}

export function silkscreenSetFontSize(): void {
	const cur = getCurrentFontSize();
	eda.sys_Dialog.showInputDialog(
		`当前: ${cur} mil | 范围: ${MIN_FONT_SIZE}~${MAX_FONT_SIZE} mil\n文字高度`,
		undefined,
		'2.字号',
		'number',
		cur,
		{ min: MIN_FONT_SIZE, max: MAX_FONT_SIZE, step: 1 },
		async (v: any) => {
			const n = Number(v);
			if (Number.isNaN(n) || v === '' || v === undefined)
				return;
			await setFontSize(n);
			showResult(await autoSilkscreenFull());
		},
	);
}

export function silkscreenSetLineWidth(): void {
	const cur = getCurrentLineWidth();
	eda.sys_Dialog.showInputDialog(
		`当前: ${cur} mil | 范围: ${MIN_LINE_WIDTH}~${MAX_LINE_WIDTH} mil\n文字笔画粗细`,
		undefined,
		'3.线宽',
		'number',
		cur,
		{ min: MIN_LINE_WIDTH, max: MAX_LINE_WIDTH, step: 1 },
		async (v: any) => {
			const n = Number(v);
			if (Number.isNaN(n) || v === '' || v === undefined)
				return;
			await setLineWidth(n);
			showResult(await autoSilkscreenFull());
		},
	);
}

export function silkscreenShowSettings(): void {
	const c = getCurrentClearance();
	const f = getCurrentFontSize();
	const l = getCurrentLineWidth();
	eda.sys_Dialog.showInformationMessage(
		`间距: ${c} mil (${(c * 0.0254).toFixed(2)}mm)\n字号: ${f} mil (${(f * 0.0254).toFixed(2)}mm)\n线宽: ${l} mil (${(l * 0.0254).toFixed(2)}mm)`,
		'当前设置',
	);
}
