import React from "react";
import { action, makeObservable, observable } from "mobx";
import { observer } from "mobx-react";

import { Dialog, showDialog } from "eez-studio-ui/dialog";

import { createObject } from "project-editor/store";
import type { ProjectStore } from "project-editor/store";
import { ProjectContext } from "project-editor/project/context";
import { _ } from "eez-studio-shared/i18n";

import {
    ZexCommand,
    zexFrameHeaderBannedReason,
    zexFrameHeaderToHex,
    zexValidateFrameHeader
} from "./zex-commands";

////////////////////////////////////////////////////////////////////////////////

/** 导入文本里能用的字段类型 */
const ZEX_IMPORT_FIELD_TYPES = ["u8", "u16", "u32", "i8", "i16", "i32", "text"];

const ZEX_IMPORT_TYPE_WIDTH: { [type: string]: number } = {
    u8: 1,
    u16: 2,
    u32: 4,
    i8: 1,
    i16: 2,
    i32: 4
};

/** 校验段类型 → 校验算法 */
const ZEX_IMPORT_CHECKSUM_TYPES: { [type: string]: string } = {
    crc16: "modbus_crc",
    crc32: "crc32",
    sum: "sum",
    xor: "xor",
    none: "none"
};

export interface ZexImportedField {
    name: string;
    type: string;
    bigEndian: boolean;
    source: string;
    value: string;
}

export interface ZexImportedCommand {
    name: string;
    frameHeader: string;
    direction: string;
    checksum: string;
    checksumPos: number;
    checksumStart: number;
    checksumLen: number;
    fields: ZexImportedField[];
}

export interface ZexImportLine {
    lineNumber: number;
    text: string;
    command?: ZexImportedCommand;
    error?: string;
}

////////////////////////////////////////////////////////////////////////////////

/** hex 文本 → 字节数组 */
function parseHexBytes(text: string): number[] | null {
    const cleaned = (text || "").replace(/\s+/g, "");

    if (!cleaned || !/^[0-9a-fA-F]+$/.test(cleaned) || cleaned.length % 2 !== 0) {
        return null;
    }

    const bytes: number[] = [];
    for (let i = 0; i < cleaned.length; i += 2) {
        bytes.push(parseInt(cleaned.substr(i, 2), 16));
    }
    return bytes;
}

/** 数值字段：hex → 按类型宽度补齐 → 有符号转换 → 十进制文本 */
function fieldValueFromHex(type: string, hex: string): string | undefined {
    const width = ZEX_IMPORT_TYPE_WIDTH[type];
    const bytes = parseHexBytes(hex);

    if (!bytes || !width) {
        return undefined;
    }

    let value = 0;
    for (let i = 0; i < width; i++) {
        value = value * 256 + (bytes[i] !== undefined ? bytes[i] : 0);
    }

    const limit = Math.pow(2, width * 8 - 1);
    if (type[0] == "i" && value >= limit) {
        value -= limit * 2;
    }

    return value.toString();
}

/** 剩余字节 → 文本；解不出就退回 hex */
function decodeBytesToText(bytes: number[]): string {
    if (!bytes.length) {
        return "";
    }

    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(
            new Uint8Array(bytes)
        );
    } catch (err) {
        return zexFrameHeaderToHex(bytes);
    }
}

/** 整帧导入时挑帧头：优先 2 字节，禁用就退 1 字节 */
function pickFrameHeader(
    bytes: number[]
): { hex: string; length: number } | undefined {
    if (bytes.length >= 2) {
        const two = bytes.slice(0, 2);
        if (!zexFrameHeaderBannedReason(two)) {
            return { hex: zexFrameHeaderToHex(two), length: 2 };
        }
    }

    const one = bytes.slice(0, 1);
    if (!zexFrameHeaderBannedReason(one)) {
        return { hex: zexFrameHeaderToHex(one), length: 1 };
    }

    return undefined;
}

/** 段是不是校验段 */
function isChecksumSegment(segment: string): boolean {
    const colon = segment.indexOf(":");
    if (colon < 0) {
        return false;
    }
    const type = segment.substring(0, colon).trim().toLowerCase();
    return ZEX_IMPORT_CHECKSUM_TYPES[type] !== undefined;
}

/** 解析一个字段段 */
function parseFieldSegment(
    segment: string,
    index: number
): { field?: ZexImportedField; error?: string } {
    const text = segment.trim();
    if (!text) {
        return { error: _("zex.command.import.error.emptyField", "Empty field segment") };
    }

    let type = "u8";
    let value = text;

    const colon = text.indexOf(":");
    if (colon >= 0) {
        const typeText = text.substring(0, colon).trim().toLowerCase();
        value = text.substring(colon + 1).trim();
        if (typeText) {
            if (ZEX_IMPORT_FIELD_TYPES.indexOf(typeText) < 0) {
                return {
                    error: _(
                        "zex.command.import.error.unknownType",
                        `未知字段类型 ${typeText}`
                    )
                };
            }
            type = typeText;
        }
    }

    if (type == "text") {
        return {
            field: {
                name: `f${index + 1}`,
                type,
                bigEndian: true,
                source: "const",
                value
            }
        };
    }

    const decimal = fieldValueFromHex(type, value);
    if (decimal === undefined) {
        return {
            error: _(
                "zex.command.import.error.badValue",
                `字段 ${type}:${value} 的值不是合法的十六进制数`
            )
        };
    }

    return {
        field: {
            name: `f${index + 1}`,
            type,
            bigEndian: true,
            source: "const",
            value: decimal
        }
    };
}

/** 解析一行 */
function parseImportLine(text: string, lineNumber: number): ZexImportLine {
    const result: ZexImportLine = { lineNumber, text };

    if (text[0] != "#") {
        result.error = _("zex.command.import.error.noHash", "Missing '#' at line start");
        return result;
    }

    const body = text.substring(1);
    const equal = body.indexOf("=");
    if (equal < 0) {
        result.error = _("zex.command.import.error.noEqual", "Missing '='");
        return result;
    }

    const name = body.substring(0, equal).trim();
    if (!name) {
        result.error = _("zex.command.import.error.noName", "Command name is empty");
        return result;
    }

    const rest = body.substring(equal + 1).trim();
    if (!rest) {
        result.error = _("zex.command.import.error.noHeader", "Missing frame header");
        return result;
    }

    const command: ZexImportedCommand = {
        name,
        frameHeader: "",
        direction: "output",
        checksum: "none",
        checksumPos: -1,
        checksumStart: 0,
        checksumLen: 0,
        fields: []
    };

    const segments = rest.split("|").map(segment => segment.trim());

    // 没有字段段：整帧 hex 导入
    if (segments.length == 1) {
        const bytes = parseHexBytes(segments[0]);
        if (!bytes || !bytes.length) {
            result.error = _(
                "zex.command.import.error.badFrame",
                "Frame is not valid hexadecimal"
            );
            return result;
        }

        const header = pickFrameHeader(bytes);
        if (!header) {
            result.error = _(
                "zex.command.import.error.badHeader",
                "Frame header is invalid: neither 1 byte nor 2 bytes can be used"
            );
            return result;
        }

        command.frameHeader = header.hex;
        command.fields.push({
            name: "data",
            type: "text",
            bigEndian: true,
            source: "const",
            value: decodeBytesToText(bytes.slice(header.length))
        });

        result.command = command;
        return result;
    }

    const headerBytes = parseHexBytes(segments[0]);
    if (!headerBytes) {
        result.error = _(
            "zex.command.import.error.headerNotHex",
            `帧头 ${segments[0]} 不是合法的十六进制数`
        );
        return result;
    }
    if (headerBytes.length > 2) {
        result.error = _("zex.command.import.error.headerTooLong", "Frame header is at most 2 bytes");
        return result;
    }
    command.frameHeader = zexFrameHeaderToHex(headerBytes);

    let fieldIndex = 0;
    for (let i = 1; i < segments.length; i++) {
        const segment = segments[i];
        if (!segment) {
            result.error = _("zex.command.import.error.emptyField", "Empty field segment");
            return result;
        }

        if (isChecksumSegment(segment)) {
            const colon = segment.indexOf(":");
            const type = segment
                .substring(0, colon)
                .trim()
                .toLowerCase();
            command.checksum = ZEX_IMPORT_CHECKSUM_TYPES[type];
            command.checksumPos = -1;
            command.checksumStart = 0;
            command.checksumLen = 0;
            continue;
        }

        const parsed = parseFieldSegment(segment, fieldIndex++);
        if (parsed.error || !parsed.field) {
            result.error = parsed.error;
            return result;
        }
        command.fields.push(parsed.field);
    }

    result.command = command;
    return result;
}

/** 解析整段导入文本：空行跳过，出错的行带行号和原因 */
export function zexParseImportText(text: string): ZexImportLine[] {
    const result: ZexImportLine[] = [];

    (text || "").split(/\r?\n/).forEach((raw, index) => {
        const trimmed = raw.trim();
        if (!trimmed) {
            return;
        }
        result.push(parseImportLine(trimmed, index + 1));
    });

    return result;
}

////////////////////////////////////////////////////////////////////////////////

interface ZexImportResultItem {
    lineNumber: number;
    name: string;
    error?: string;
}

const ZexCommandImportDialog = observer(
    class ZexCommandImportDialog extends React.Component<{
        onOk: () => void;
        onCancel: () => void;
    }> {
        static contextType = ProjectContext;
        declare context: React.ContextType<typeof ProjectContext>;

        text: string = "";
        results: ZexImportResultItem[] = [];
        importedCount: number = 0;

        constructor(props: { onOk: () => void; onCancel: () => void }) {
            super(props);

            makeObservable(this, {
                text: observable,
                results: observable,
                importedCount: observable
            });
        }

        /** 导入：追加到已有指令后面，同名指令跳过 */
        importCommands = action(() => {
            const projectStore = this.context;
            const zexCommands = (projectStore.project as any)?.zexCommands;

            if (!zexCommands) {
                this.results = [
                    {
                        lineNumber: 0,
                        name: "",
                        error: _(
                            "zex.command.import.noSupport",
                            "Custom commands are not supported by this project type"
                        )
                    }
                ];
                this.importedCount = 0;
                return;
            }

            const existing: ZexCommand[] = zexCommands.commands || [];
            const names = new Set(existing.map(command => command.name));
            const allCommands = [...existing];
            const results: ZexImportResultItem[] = [];
            let imported = 0;

            for (const line of zexParseImportText(this.text)) {
                if (line.error || !line.command) {
                    results.push({
                        lineNumber: line.lineNumber,
                        name: "",
                        error: line.error
                    });
                    continue;
                }

                const command = line.command;

                if (names.has(command.name)) {
                    results.push({
                        lineNumber: line.lineNumber,
                        name: command.name,
                        error: _("zex.command.import.duplicate", "Command with the same name already exists, skipped")
                    });
                    continue;
                }

                const headerCheck = zexValidateFrameHeader(
                    command.frameHeader,
                    command.direction,
                    allCommands
                );

                if (!headerCheck.valid) {
                    results.push({
                        lineNumber: line.lineNumber,
                        name: command.name,
                        error: headerCheck.error
                    });
                    continue;
                }

                const created = createObject<ZexCommand>(
                    projectStore,
                    {
                        name: command.name,
                        frameHeader: command.frameHeader,
                        direction: command.direction,
                        description: "",
                        checksum: command.checksum,
                        checksumPos: command.checksumPos,
                        checksumStart: command.checksumStart,
                        checksumLen: command.checksumLen,
                        fields: command.fields as any
                    },
                    ZexCommand
                );

                projectStore.addObject(zexCommands.commands, created);
                allCommands.push(created);
                names.add(command.name);
                imported++;

                results.push({
                    lineNumber: line.lineNumber,
                    name: command.name
                });
            }

            this.results = results;
            this.importedCount = imported;
        });

        render() {
            const failed = this.results.filter(result => result.error);

            return (
                <Dialog
                    modal={true}
                    backdrop="static"
                    size="large"
                    title={_("zex.command.import.dialog", "Import commands")}
                    okButtonText={_("zex.command.import", "Import")}
                    okEnabled={() => this.text.trim().length > 0}
                    onOk={() => {
                        this.importCommands();
                        return false;
                    }}
                    onCancel={this.props.onCancel}
                >
                    <textarea
                        className="form-control"
                        style={{ height: "220px", fontFamily: "monospace" }}
                        value={this.text}
                        onChange={event => {
                            this.text = event.target.value;
                        }}
                        placeholder={"#01=5AA5|u8:07|u8:10|u32:000001|crc16:EC3"}
                    />
                    <div className="text-muted small mt-1">
                        {_(
                            "zex.command.import.syntax",
                            "一行一条：#名字=帧头|字段|字段|…；字段写成 类型:值，值是十六进制；没有 | 的行按整帧导入"
                        )}
                    </div>

                    {this.results.length > 0 && (
                        <div className="mt-2">
                            <div>
                                {_(
                                    "zex.command.import.summary",
                                    `导入 ${this.importedCount} 条成功，${failed.length} 条失败`
                                )}
                            </div>
                            {failed.length > 0 && (
                                <ul className="text-danger small mb-0">
                                    {failed.map(result => (
                                        <li key={result.lineNumber}>
                                            {_(
                                                "zex.command.import.lineError",
                                                `第 ${result.lineNumber} 行：${result.error || ""}`
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}
                </Dialog>
            );
        }
    }
);

////////////////////////////////////////////////////////////////////////////////

export function showZexCommandImportDialog(projectStore: ProjectStore) {
    showDialog(
        <ProjectContext.Provider value={projectStore}>
            <ZexCommandImportDialog onOk={() => {}} onCancel={() => {}} />
        </ProjectContext.Provider>
    );
}
