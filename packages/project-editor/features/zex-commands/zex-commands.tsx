import { makeObservable, observable } from "mobx";

import {
    ClassInfo,
    EnumItem,
    EezObject,
    IEezObject,
    IMessage,
    MessageType,
    PropertyType,
    getParent,
    registerClass
} from "project-editor/core/object";

import { Message } from "project-editor/store";
import type { ProjectStore } from "project-editor/store";
import { ProjectEditor } from "project-editor/project-editor-interface";
import type { ProjectEditorFeature } from "project-editor/store/features";
import { getZexWidgetTargetLabel } from "project-editor/zex/widget-common";
import { _ } from "eez-studio-shared/i18n";
import { isZexScreenWidget, isZexUserWidgetWidget } from "project-editor/zex/zex-family";

////////////////////////////////////////////////////////////////////////////////

/** 指令方向：output = 屏发给 MCU，input = MCU 发给屏 */
export type ZexCommandDirection = "output" | "input";

/** 负载字段取值来源 */
export type ZexCommandFieldSource = "const" | "widget" | "variable";

export const ZEX_COMMAND_DIRECTIONS: ZexCommandDirection[] = [
    "output",
    "input"
];

/** 负载字段类型，与 .zzb 的 arg_desc arg_type 一一对应 */
export const ZEX_COMMAND_FIELD_TYPES = [
    "u8",
    "u16",
    "u32",
    "i8",
    "i16",
    "i32",
    "text"
];

export const ZEX_COMMAND_FIELD_SOURCES: ZexCommandFieldSource[] = [
    "const",
    "widget",
    "variable"
];

/** 校验算法 */
export type ZexCommandChecksum =
    | "none"
    | "modbus_crc"
    | "crc32"
    | "sum"
    | "xor";

export const ZEX_COMMAND_CHECKSUMS: ZexCommandChecksum[] = [
    "none",
    "modbus_crc",
    "crc32",
    "sum",
    "xor"
];

/** 内置指令集帧头 / ADM 传输层帧头：自定义指令不能占用 */
export const ZEX_BUILTIN_FRAME_HEADER = "5AA5";
export const ZEX_ADM_FRAME_HEADER = "5ACC";

/** Modbus 从站地址区间 */
export const ZEX_MODBUS_ADDRESS_MIN = 0x01;
export const ZEX_MODBUS_ADDRESS_MAX = 0xf7;

export function zexCommandDirectionLabel(direction: string): string {
    switch (direction) {
        case "output":
            return _("zex.command.direction.output", "Output (screen to MCU)");
        case "input":
            return _("zex.command.direction.input", "Input (MCU to screen)");
    }
    return direction;
}

export function zexCommandFieldSourceLabel(source: string): string {
    switch (source) {
        case "const":
            return _("zex.command.field.source.const", "Fixed value");
        case "widget":
            return _("zex.command.field.source.widget", "Widget");
        case "variable":
            return _("zex.command.field.source.variable", "Variable");
    }
    return source;
}

export function zexCommandChecksumLabel(checksum: string): string {
    switch (checksum) {
        case "none":
            return _("zex.command.checksum.none", "No checksum");
        case "modbus_crc":
            return _("zex.command.checksum.modbus_crc", "CRC-16 / MODBUS");
        case "crc32":
            return _("zex.command.checksum.crc32", "CRC-32");
        case "sum":
            return _("zex.command.checksum.sum", "Sum (low 8 bits)");
        case "xor":
            return _("zex.command.checksum.xor", "XOR");
    }
    return checksum;
}

/** 校验字节数：无校验为 0 */
export function zexCommandChecksumSize(checksum: string): number {
    switch (checksum) {
        case "modbus_crc":
            return 2;
        case "crc32":
            return 4;
        case "sum":
        case "xor":
            return 1;
    }
    return 0;
}

/** 校验覆盖范围里帧头占多少 */
export interface ZexChecksumCoverage {
    /** 参与校验的起始偏移，相对帧的第一个字节 */
    start: number;
    /** 参与校验的长度；0 表示整帧 */
    length: number;
    /** 帧头字节数 */
    headerBytes: number;
    /** 帧头里参与校验的字节数 */
    headerCovered: number;
    /** 帧头整体参与校验 */
    headerIn: boolean;
    /** 帧头只参与了一部分 */
    headerPartial: boolean;
}

/**
 * 算校验覆盖范围
 * 偏移从帧的第一个字节（帧头）算起，长度 0 表示整帧参与（校验字节本身除外）
 */
export function zexCommandChecksumCoverage(
    headerBytes: number,
    start: number,
    length: number
): ZexChecksumCoverage {
    let covered: number;
    if (length === 0) {
        covered = headerBytes;
    } else {
        const lo = Math.max(0, Math.min(start, headerBytes));
        const hi = Math.max(0, Math.min(start + length, headerBytes));
        covered = Math.max(0, hi - lo);
    }
    return {
        start,
        length,
        headerBytes,
        headerCovered: covered,
        headerIn: headerBytes > 0 && covered >= headerBytes,
        headerPartial: covered > 0 && covered < headerBytes
    };
}

/** 控件候选：指令是工程级的，控件跨页列出；打包时按组件所在页解析成页内号 */
export function getZexProjectWidgetNames(object: IEezObject): EnumItem[] {
    let project: any;
    try {
        project = ProjectEditor.getProject(object);
    } catch (err) {
        return [];
    }

    const result: EnumItem[] = [];
    const usedIds = new Set<string>();

    for (const page of project?.userPages || []) {
        const pageName = page?.name || "";

        for (const widget of page?._zexWidgets || []) {
            if (
                isZexScreenWidget(widget) ||
                isZexUserWidgetWidget(widget)
            ) {
                continue;
            }

            const id = widget?.identifier || widget?.objID;
            if (!id || usedIds.has(id)) {
                continue;
            }
            usedIds.add(id);

            const label = getZexWidgetTargetLabel(widget);

            result.push({
                id,
                label: pageName ? `${pageName} / ${label}` : label
            });
        }
    }

    return result;
}

/** 全局变量名候选；指令是工程级的，不取页内局部变量 */
export function getZexGlobalVariableNames(object: IEezObject): EnumItem[] {
    let project: any;
    try {
        project = ProjectEditor.getProject(object);
    } catch (err) {
        return [];
    }

    return (project?.variables?.globalVariables || [])
        .filter((variable: any) => variable?.name)
        .map((variable: any) => ({
            id: variable.name,
            label: variable.name
        }));
}

/** 方向是否匹配：老工程里的 send / recv 也认 */
export function zexCommandDirectionMatches(
    direction: string,
    wanted: ZexCommandDirection
): boolean {
    if (direction == wanted) {
        return true;
    }
    return wanted == "output" ? direction == "send" : direction == "recv";
}

/** 方向归一：老工程里的 send / recv 也认 */
export function zexNormalizeDirection(direction: string): ZexCommandDirection {
    return direction == "input" || direction == "recv" ? "input" : "output";
}

/** 帧头文本 → 字节数组；不是 1~2 字节 hex 时返回 null */
export function zexParseFrameHeader(text: string): number[] | null {
    const cleaned = (text || "")
        .replace(/\s+/g, "")
        .replace(/^0[xX]/, "");

    if (!cleaned || !/^[0-9a-fA-F]+$/.test(cleaned)) {
        return null;
    }

    if (cleaned.length % 2 !== 0 || cleaned.length < 2 || cleaned.length > 4) {
        return null;
    }

    const bytes: number[] = [];
    for (let i = 0; i < cleaned.length; i += 2) {
        bytes.push(parseInt(cleaned.substr(i, 2), 16));
    }
    return bytes;
}

/** 字节数组 → 大写 hex 串 */
export function zexFrameHeaderToHex(bytes: number[]): string {
    return bytes
        .map(b => b.toString(16).toUpperCase().padStart(2, "0"))
        .join("");
}

/** 帧头是否落在禁用值里（不含同方向唯一性检查） */
export function zexFrameHeaderBannedReason(bytes: number[]): string | undefined {
    const hex = zexFrameHeaderToHex(bytes);

    if (hex == ZEX_BUILTIN_FRAME_HEADER) {
        return _(
            "zex.command.frameHeader.builtin",
            "帧头 5AA5 是内置指令集帧头，自定义指令不能占用"
        );
    }

    if (hex == ZEX_ADM_FRAME_HEADER) {
        return _(
            "zex.command.frameHeader.adm",
            "帧头 5ACC 是 ADM 传输层帧头，自定义指令不能占用"
        );
    }

    if (
        bytes.length == 1 &&
        bytes[0] >= ZEX_MODBUS_ADDRESS_MIN &&
        bytes[0] <= ZEX_MODBUS_ADDRESS_MAX
    ) {
        return _(
            "zex.command.frameHeader.modbus",
            "单字节帧头落在 Modbus 从站地址区间 0x01~0xF7，请改成 0x00 或 0xF8~0xFF"
        );
    }

    return undefined;
}

export interface ZexFrameHeaderResult {
    valid: boolean;
    bytes?: number[];
    error?: string;
}

/** 帧头合法性：格式、禁用值、同方向唯一 */
export function zexValidateFrameHeader(
    text: string,
    direction: string,
    siblings: ZexCommand[],
    self?: ZexCommand
): ZexFrameHeaderResult {
    const bytes = zexParseFrameHeader(text);
    if (!bytes) {
        return {
            valid: false,
            error: _(
                "zex.command.frameHeader.invalid",
                "帧头必须是 1~2 字节的十六进制数，例如 5A 或 5AA5"
            )
        };
    }

    const hex = zexFrameHeaderToHex(bytes);

    const banned = zexFrameHeaderBannedReason(bytes);
    if (banned) {
        return { valid: false, error: banned };
    }

    const wanted = zexNormalizeDirection(direction);
    const duplicate = siblings.find(
        other =>
            other !== self &&
            other?.frameHeader &&
            zexNormalizeDirection(other.direction) == wanted &&
            zexParseFrameHeader(other.frameHeader) &&
            zexFrameHeaderToHex(zexParseFrameHeader(other.frameHeader)!) == hex
    );

    if (duplicate) {
        return {
            valid: false,
            error: _(
                "zex.command.frameHeader.duplicate",
                `帧头 ${hex} 已被同方向的指令「${duplicate.name || ""}」占用`
            )
        };
    }

    return { valid: true, bytes };
}

/** 内置协议指令：命令字固定，走协议包装（LEN + 命令字 + 校验），不碰用户定义的字段 */
export interface ZexBuiltinCommand {
    code: number;
    name: string;
    direction: ZexCommandDirection;
}

export const ZEX_BUILTIN_COMMANDS: ZexBuiltinCommand[] = [
    { code: 0x00, name: "ACK", direction: "input" },
    { code: 0x01, name: "NAK", direction: "input" },
    { code: 0x02, name: "PING", direction: "input" },
    { code: 0x03, name: "PONG", direction: "input" },
    { code: 0x04, name: "HELLO", direction: "input" },
    { code: 0x05, name: "HELLO_ACK", direction: "input" },
    { code: 0x06, name: "VERSION", direction: "input" },
    { code: 0x07, name: "RESET", direction: "input" },
    { code: 0x08, name: "SET_PARAM", direction: "input" },
    { code: 0x09, name: "GET_PARAM", direction: "input" },
    { code: 0x0a, name: "SCHEMA_QUERY", direction: "input" },

    { code: 0x10, name: "PAGE_SWITCH", direction: "input" },
    { code: 0x11, name: "PAGE_QUERY", direction: "input" },
    { code: 0x12, name: "PAGE_PREV", direction: "input" },
    { code: 0x14, name: "PAGE_STACK_PUSH", direction: "input" },
    { code: 0x15, name: "PAGE_STACK_POP", direction: "input" },
    { code: 0x16, name: "PAGE_CREATE", direction: "input" },

    { code: 0x20, name: "WIDGET_SET_TEXT", direction: "input" },
    { code: 0x21, name: "WIDGET_GET_TEXT", direction: "input" },
    { code: 0x22, name: "WIDGET_SET_VALUE", direction: "input" },
    { code: 0x23, name: "WIDGET_GET_VALUE", direction: "input" },
    { code: 0x24, name: "WIDGET_SET_IMAGE", direction: "input" },
    { code: 0x25, name: "WIDGET_SET_COLOR", direction: "input" },
    { code: 0x26, name: "WIDGET_SET_FLAGS", direction: "input" },
    { code: 0x27, name: "WIDGET_SET_STATUS", direction: "input" },
    { code: 0x2d, name: "USER_WIDGET_ADD", direction: "input" },
    { code: 0x2e, name: "USER_WIDGET_QUERY", direction: "input" },
    { code: 0x2f, name: "WIDGET_SET_BG_OPA", direction: "input" },
    { code: 0x30, name: "WIDGET_GET_BG_OPA", direction: "input" },
    { code: 0x31, name: "USER_WIDGET_SET_VALUE", direction: "input" },
    { code: 0x32, name: "USER_WIDGET_SET_TEXT", direction: "input" },
    { code: 0x33, name: "WIDGET_SET_BG_COLOR", direction: "input" },
    { code: 0x34, name: "WIDGET_SET_SPECTRUM_DATA", direction: "input" },
    { code: 0x35, name: "WIDGET_SET_IMG_RECOLOR", direction: "input" },
    { code: 0x36, name: "WIDGET_SET_IMG_OPA", direction: "input" },
    { code: 0x37, name: "WIDGET_SET_POINTS", direction: "input" },
    { code: 0x38, name: "WIDGET_SET_QR", direction: "input" },
    { code: 0x39, name: "WIDGET_SET_QR_MODULES", direction: "input" },
    { code: 0x3a, name: "WIDGET_SET_VALUE_ANIM", direction: "input" },
    { code: 0x3b, name: "WIDGET_SET_QR_COLOR", direction: "input" },
    { code: 0x3c, name: "WIDGET_SET_IMAGE_NAME", direction: "input" },
    { code: 0x3d, name: "WIDGET_DROPDOWN_OPEN", direction: "input" },
    { code: 0x3e, name: "WIDGET_CALENDAR_SET", direction: "input" },
    { code: 0x3f, name: "WIDGET_CALENDAR_GET", direction: "input" },

    { code: 0x40, name: "VAR_WRITE", direction: "input" },
    { code: 0x41, name: "VAR_READ", direction: "input" },
    { code: 0x42, name: "VAR_WRITE_BATCH", direction: "input" },
    { code: 0x43, name: "VAR_READ_BATCH", direction: "input" },
    { code: 0x44, name: "VAR_SUBSCRIBE", direction: "input" },
    { code: 0x45, name: "VAR_UNSUBSCRIBE", direction: "input" },
    { code: 0x46, name: "WIDGET_CLOCK_SET", direction: "input" },
    { code: 0x47, name: "WIDGET_CLOCK_GET", direction: "input" },
    { code: 0x48, name: "WIDGET_STATUSBAR_SET_SLOT", direction: "input" },
    { code: 0x49, name: "WIDGET_STEP", direction: "input" },
    { code: 0x4a, name: "WIDGET_KEYBOARD_VISIBLE", direction: "input" },

    { code: 0x60, name: "IMG_SHOW", direction: "input" },
    { code: 0x61, name: "DRAW_RECT", direction: "input" },
    { code: 0x62, name: "DRAW_LINE", direction: "input" },
    { code: 0x63, name: "DRAW_CLEAR", direction: "input" },

    { code: 0x70, name: "BACKLIGHT", direction: "input" },
    { code: 0x71, name: "BUZZER", direction: "input" },
    { code: 0x72, name: "RTC_SET", direction: "input" },
    { code: 0x73, name: "RTC_GET", direction: "input" },

    { code: 0x80, name: "EVT_TOUCH", direction: "output" },
    { code: 0x81, name: "EVT_WIDGET", direction: "output" },
    { code: 0x82, name: "EVT_VAR_CHANGED", direction: "output" },
    { code: 0x83, name: "EVT_PAGE_CHANGED", direction: "output" },
    { code: 0x84, name: "EVT_KEY", direction: "input" },
    { code: 0x85, name: "EVT_USER_DATA", direction: "output" },
    { code: 0x86, name: "EVT_ENCODER", direction: "output" },
    { code: 0x87, name: "SIM_TOUCH", direction: "input" },
    { code: 0x88, name: "SIM_KEY", direction: "input" },

    { code: 0x90, name: "ECHO", direction: "input" },
    { code: 0x91, name: "DUMP_PAGE", direction: "input" },
    { code: 0x92, name: "EVENT_PULL", direction: "input" },
    { code: 0x93, name: "EVENT_STATUS", direction: "input" }
];

const ZEX_BUILTIN_REF_PREFIX = "@builtin:";

export function zexBuiltinCommandRef(code: number): string {
    return (
        ZEX_BUILTIN_REF_PREFIX +
        code.toString(16).toUpperCase().padStart(2, "0")
    );
}

export function zexBuiltinCommandLabel(code: number): string {
    return "0x" + code.toString(16).toUpperCase().padStart(2, "0");
}

/** 这个引用指的是不是内置指令 */
export function isZexBuiltinCommandRef(ref: string): boolean {
    return (
        typeof ref == "string" &&
        ref.startsWith(ZEX_BUILTIN_REF_PREFIX) &&
        ZEX_BUILTIN_COMMANDS.some(
            command => zexBuiltinCommandRef(command.code) == ref
        )
    );
}

/** 指令候选：自定义指令（用户定义字段，原样收发）+ 内置指令（协议包装） */
export function getZexCommandTargets(
    object: IEezObject,
    direction: ZexCommandDirection
): EnumItem[] {
    let project: any;
    try {
        project = ProjectEditor.getProject(object);
    } catch (err) {
        return [];
    }

    const commands: ZexCommand[] = project?.zexCommands?.commands || [];

    return [
        ...commands
            .filter(
                command =>
                    command?.name &&
                    zexCommandDirectionMatches(command.direction, direction)
            )
            .map(command => ({
                id: command.name,
                label: `${command.name} [${(command.frameHeader || "?").toUpperCase()}]`
            })),
        ...ZEX_BUILTIN_COMMANDS.filter(
            command => command.direction == direction
        ).map(command => ({
            id: zexBuiltinCommandRef(command.code),
            label: `${_("zex.dataCommand.builtin", "Built-in")} ${zexBuiltinCommandLabel(
                command.code
            )} ${command.name}`
        }))
    ];
}

/** 工程里某一方向、还没被用掉的指令 */
export function pickZexCommand(
    project: any,
    direction: ZexCommandDirection,
    used: Set<string>
): string {
    const commands: any[] = project?.zexCommands?.commands || [];
    const hit = commands.find(
        command =>
            command?.name &&
            !used.has(command.name) &&
            zexCommandDirectionMatches(command.direction, direction)
    );
    return hit?.name || "";
}

////////////////////////////////////////////////////////////////////////////////

export class ZexCommandField extends EezObject {
    name: string;
    type: string;
    bigEndian: boolean;
    source: string;
    value: string;
    variable: string;
    widget: string;

    static classInfo: ClassInfo = {
        label: (object: ZexCommandField) => object.name || "Field",

        properties: [
            {
                name: "name",
                displayName: _("zex.command.field.name", "Name"),
                type: PropertyType.String
            },
            {
                name: "type",
                displayName: _("zex.command.field.type", "Type"),
                type: PropertyType.Enum,
                enumItems: () =>
                    ZEX_COMMAND_FIELD_TYPES.map(type => ({
                        id: type,
                        label: type
                    })),
                enumDisallowUndefined: true
            },
            {
                name: "bigEndian",
                displayName: _("zex.command.field.bigEndian", "Big endian"),
                type: PropertyType.Boolean,
                checkboxStyleSwitch: true
            },
            {
                name: "source",
                displayName: _("zex.command.field.source", "Source"),
                type: PropertyType.Enum,
                enumItems: () =>
                    ZEX_COMMAND_FIELD_SOURCES.map(source => ({
                        id: source,
                        label: zexCommandFieldSourceLabel(source)
                    })),
                enumDisallowUndefined: true
            },
            {
                name: "value",
                displayName: _("zex.command.field.value", "Value"),
                type: PropertyType.String,
                disabled: (field: ZexCommandField) => field.source != "const"
            },
            {
                name: "variable",
                displayName: _("zex.command.field.variable", "Variable"),
                type: PropertyType.Enum,
                enumItems: (field: ZexCommandField) =>
                    getZexGlobalVariableNames(field),
                disabled: (field: ZexCommandField) => field.source != "variable"
            },
            {
                name: "widget",
                displayName: _("zex.command.field.widget", "Widget"),
                type: PropertyType.Enum,
                enumItems: (field: ZexCommandField) =>
                    getZexProjectWidgetNames(field),
                disabled: (field: ZexCommandField) => field.source != "widget"
            }
        ],

        defaultValue: {
            type: "u8",
            bigEndian: true,
            source: "const"
        },

        check: (field: ZexCommandField, messages: IMessage[]) => {
            if (!field.name) {
                messages.push(
                    new Message(
                        MessageType.ERROR,
                        "Field name is not set",
                        field
                    )
                );
            }

            if (field.source == "const" && field.value == undefined) {
                messages.push(
                    new Message(
                        MessageType.ERROR,
                        "Field value is not set",
                        field
                    )
                );
            }

            if (field.source == "variable" && !field.variable) {
                messages.push(
                    new Message(
                        MessageType.ERROR,
                        "Field variable is not set",
                        field
                    )
                );
            }

            if (field.source == "widget" && !field.widget) {
                messages.push(
                    new Message(
                        MessageType.ERROR,
                        "Field widget is not set",
                        field
                    )
                );
            }
        }
    };

    override makeEditable() {
        super.makeEditable();

        makeObservable(this, {
            name: observable,
            type: observable,
            bigEndian: observable,
            source: observable,
            value: observable,
            variable: observable,
            widget: observable
        });
    }
}

registerClass("ZexCommandField", ZexCommandField);

////////////////////////////////////////////////////////////////////////////////

export class ZexCommand extends EezObject {
    name: string;
    frameHeader: string;
    direction: string;
    description: string;
    checksum: string;
    checksumPos: number;
    checksumStart: number;
    checksumLen: number;
    fields: ZexCommandField[];

    static classInfo: ClassInfo = {
        label: (object: ZexCommand) => object.name || "Command",

        properties: [
            {
                name: "name",
                displayName: _("zex.command.name", "Name"),
                type: PropertyType.String
            },
            {
                name: "frameHeader",
                displayName: _("zex.command.frameHeader", "Frame header"),
                type: PropertyType.String
            },
            {
                name: "direction",
                displayName: _("zex.command.direction", "Direction"),
                type: PropertyType.Enum,
                enumItems: () =>
                    ZEX_COMMAND_DIRECTIONS.map(direction => ({
                        id: direction,
                        label: zexCommandDirectionLabel(direction)
                    })),
                enumDisallowUndefined: true
            },
            {
                name: "description",
                displayName: _("zex.command.description", "Description"),
                type: PropertyType.String
            },
            {
                name: "checksum",
                displayName: _("zex.command.checksum", "Checksum"),
                type: PropertyType.Enum,
                enumItems: () =>
                    ZEX_COMMAND_CHECKSUMS.map(checksum => ({
                        id: checksum,
                        label: zexCommandChecksumLabel(checksum)
                    })),
                enumDisallowUndefined: true
            },
            {
                name: "checksumPos",
                displayName: _("zex.command.checksumPos", "Checksum position"),
                type: PropertyType.Number
            },
            {
                name: "checksumStart",
                displayName: _("zex.command.checksumStart", "Checksum start"),
                type: PropertyType.Number
            },
            {
                name: "checksumLen",
                displayName: _("zex.command.checksumLen", "Checksum length"),
                type: PropertyType.Number
            },
            {
                name: "fields",
                type: PropertyType.Array,
                typeClass: ZexCommandField,
                defaultValue: [],
                partOfNavigation: false,
                enumerable: false,
                hideInPropertyGrid: true
            }
        ],

        defaultValue: {
            direction: "output",
            frameHeader: "",
            checksum: "none",
            checksumPos: -1,
            checksumStart: 0,
            checksumLen: 0,
            fields: []
        },

        // 老工程里的 send / recv 读进来就换成 output / input
        beforeLoadHook: (object: IEezObject, jsObject: any) => {
            if (jsObject.direction == "send") {
                jsObject.direction = "output";
            } else if (jsObject.direction == "recv") {
                jsObject.direction = "input";
            }
        },

        // 添加按钮走这里：弹窗里填完再落地，取消就 reject(undefined)
        newItem: async (parent: IEezObject) => {
            const { showNewZexCommandDialog } = require("./ZexCommandDialog");
            return await showNewZexCommandDialog(
                ProjectEditor.getProjectStore(parent)
            );
        },

        check: (command: ZexCommand, messages: IMessage[]) => {
            const siblings = (getParent(command) as any) as ZexCommand[];

            if (!command.name) {
                messages.push(
                    new Message(
                        MessageType.ERROR,
                        "Command name is not set",
                        command
                    )
                );
            } else if (
                siblings.some(
                    other => other !== command && other.name == command.name
                )
            ) {
                messages.push(
                    new Message(
                        MessageType.ERROR,
                        `Command name "${command.name}" is not unique`,
                        command
                    )
                );
            }

            const header = zexValidateFrameHeader(
                command.frameHeader || "",
                command.direction,
                siblings,
                command
            );

            if (!header.valid) {
                messages.push(
                    new Message(MessageType.ERROR, header.error!, command)
                );
            }

            if (zexNormalizeDirection(command.direction) == "input") {
                for (const field of command.fields) {
                    if (field.type == "text") {
                        messages.push(
                            new Message(
                                MessageType.ERROR,
                                "输入方向的指令不允许 text 字段：变长字段没法对齐字节流",
                                field
                            )
                        );
                    }
                }
            }
        }
    };

    override makeEditable() {
        super.makeEditable();

        makeObservable(this, {
            name: observable,
            frameHeader: observable,
            direction: observable,
            description: observable,
            checksum: observable,
            checksumPos: observable,
            checksumStart: observable,
            checksumLen: observable,
            fields: observable
        });
    }
}

registerClass("ZexCommand", ZexCommand);

////////////////////////////////////////////////////////////////////////////////

export class ZexCommands extends EezObject {
    commands: ZexCommand[];

    static classInfo: ClassInfo = {
        label: () => "Commands",

        properties: [
            {
                name: "commands",
                type: PropertyType.Array,
                typeClass: ZexCommand,
                hideInPropertyGrid: true
            }
        ],

        icon: "material:send"
    };

    override makeEditable() {
        super.makeEditable();

        makeObservable(this, {
            commands: observable
        });
    }
}

registerClass("ZexCommands", ZexCommands);

////////////////////////////////////////////////////////////////////////////////

/** Commands 面板的「导入」入口：批量导入一批自定义指令 */
export function zexShowZexCommandImportDialog(projectStore: ProjectStore) {
    const { showZexCommandImportDialog } = require("./ZexCommandImportDialog");
    showZexCommandImportDialog(projectStore);
}

const feature: ProjectEditorFeature = {
    name: "eezstudio-project-feature-zex-commands",
    version: "0.1.0",
    description: "User defined serial commands",
    author: "ZEX",
    authorLogo: "../eez-studio-ui/_images/eez_logo.png",
    displayName: _("zex.commands", "Commands"),
    mandatory: true,
    key: "zexCommands",
    type: PropertyType.Object,
    typeClass: ZexCommands,
    icon: "material:send",
    create: () => {
        return {
            commands: []
        };
    }
};

export default feature;
