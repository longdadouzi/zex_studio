import React from "react";
import { action, makeObservable, observable } from "mobx";
import { observer } from "mobx-react";

import { Dialog, showDialog } from "eez-studio-ui/dialog";
import { IconAction } from "eez-studio-ui/action";
import {
    NumberInputProperty,
    PropertyList,
    SelectProperty,
    TextInputProperty
} from "eez-studio-ui/properties";

import { createObject } from "project-editor/store";
import type { ProjectStore } from "project-editor/store";
import { ProjectContext } from "project-editor/project/context";
import { _ } from "eez-studio-shared/i18n";

import {
    ZEX_COMMAND_CHECKSUMS,
    ZEX_COMMAND_DIRECTIONS,
    ZEX_COMMAND_FIELD_SOURCES,
    ZEX_COMMAND_FIELD_TYPES,
    ZexCommand,
    ZexCommandField,
    getZexGlobalVariableNames,
    getZexProjectWidgetNames,
    zexCommandChecksumCoverage,
    zexCommandChecksumLabel,
    zexCommandChecksumSize,
    zexCommandDirectionLabel,
    zexCommandFieldSourceLabel,
    zexNormalizeDirection,
    zexValidateFrameHeader
} from "./zex-commands";

////////////////////////////////////////////////////////////////////////////////

interface FieldDraft {
    name: string;
    type: string;
    bigEndian: boolean;
    source: string;
    value: string;
    variable: string;
    widget: string;
    /** 编辑已有指令时对应的工程字段；新建的字段没有 */
    object?: ZexCommandField;
}

function fieldValues(draft: FieldDraft) {
    return {
        name: draft.name.trim(),
        type: draft.type,
        bigEndian: draft.bigEndian,
        source: draft.source,
        value: draft.value,
        variable: draft.variable,
        widget: draft.widget
    };
}

////////////////////////////////////////////////////////////////////////////////

const ZexCommandDialog = observer(
    class ZexCommandDialog extends React.Component<{
        command?: ZexCommand;
        onOk: (command: ZexCommand) => void;
        onCancel: () => void;
    }> {
        static contextType = ProjectContext;
        declare context: React.ContextType<typeof ProjectContext>;

        name: string = "";
        frameHeader: string = "";
        direction: string = "output";
        description: string = "";
        checksum: string = "none";
        checksumPos: number = -1;
        checksumStart: number = 0;
        checksumLen: number = 0;
        fields: FieldDraft[] = [];

        constructor(props: {
            command?: ZexCommand;
            onOk: (command: ZexCommand) => void;
            onCancel: () => void;
        }) {
            super(props);

            const command = props.command;
            if (command) {
                this.name = command.name || "";
                this.frameHeader = command.frameHeader || "";
                this.direction = command.direction || "output";
                this.description = command.description || "";
                this.checksum = command.checksum || "none";
                this.checksumPos = command.checksumPos ?? -1;
                this.checksumStart = command.checksumStart ?? 0;
                this.checksumLen = command.checksumLen ?? 0;
                this.fields = command.fields.map(field => ({
                    name: field.name || "",
                    type: field.type || "u8",
                    bigEndian: !!field.bigEndian,
                    source: field.source || "const",
                    value: field.value || "",
                    variable: field.variable || "",
                    widget: field.widget || "",
                    object: field
                }));
            }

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

        addField = action(() => {
            this.fields.push({
                name: "",
                type: "u8",
                bigEndian: true,
                source: "const",
                value: "",
                variable: "",
                widget: ""
            });
        });

        removeField = action((index: number) => {
            this.fields.splice(index, 1);
        });

        updateField = action((index: number, patch: Partial<FieldDraft>) => {
            this.fields[index] = { ...this.fields[index], ...patch };
        });

        /** 帧头合法性：同方向内不能撞号 */
        frameHeaderCheck = () => {
            const commands: ZexCommand[] =
                (this.context.project as any)?.zexCommands?.commands || [];
            return zexValidateFrameHeader(
                this.frameHeader,
                this.direction,
                commands,
                this.props.command
            );
        };

        okEnabled = () => {
            if (!this.name.trim()) {
                return false;
            }

            if (!this.frameHeaderCheck().valid) {
                return false;
            }

            for (const field of this.fields) {
                if (!field.name.trim()) {
                    return false;
                }
                if (field.source == "variable" && !field.variable) {
                    return false;
                }
                if (field.source == "widget" && !field.widget) {
                    return false;
                }
                // 输入方向不能有变长字段
                if (
                    zexNormalizeDirection(this.direction) == "input" &&
                    field.type == "text"
                ) {
                    return false;
                }
            }

            return true;
        };

        onOk = () => {
            if (!this.okEnabled()) {
                return false;
            }

            const projectStore = this.context;
            const command = this.props.command;

            if (!command) {
                this.props.onOk(
                    createObject<ZexCommand>(
                        projectStore,
                        {
                            name: this.name.trim(),
                            frameHeader: this.frameHeader.trim().toUpperCase(),
                            direction: this.direction,
                            description: this.description,
                            checksum: this.checksum,
                            checksumPos: this.checksumPos,
                            checksumStart: this.checksumStart,
                            checksumLen: this.checksumLen,
                            fields: this.fields.map(fieldValues) as any
                        },
                        ZexCommand
                    )
                );
                return true;
            }

            projectStore.updateObject(command, {
                name: this.name.trim(),
                frameHeader: this.frameHeader.trim().toUpperCase(),
                direction: this.direction,
                description: this.description,
                checksum: this.checksum,
                checksumPos: this.checksumPos,
                checksumStart: this.checksumStart,
                checksumLen: this.checksumLen
            });

            // 字段逐条对齐：已有的改、新的加、删掉的删
            const remaining = [...command.fields];

            for (const draft of this.fields) {
                const values = fieldValues(draft);

                if (draft.object && remaining.indexOf(draft.object) >= 0) {
                    remaining.splice(remaining.indexOf(draft.object), 1);
                    projectStore.updateObject(draft.object, values);
                } else {
                    projectStore.addObject(
                        command.fields,
                        createObject<ZexCommandField>(
                            projectStore,
                            values,
                            ZexCommandField
                        )
                    );
                }
            }

            for (const field of remaining) {
                projectStore.deleteObject(field);
            }

            this.props.onOk(command);
            return true;
        };

        renderFieldRow(field: FieldDraft, index: number) {
            return (
                <tr key={index}>
                    <td>
                        <input
                            className="form-control"
                            value={field.name}
                            onChange={event =>
                                this.updateField(index, {
                                    name: event.target.value
                                })
                            }
                        />
                    </td>
                    <td>
                        <select
                            className="form-select"
                            value={field.type}
                            onChange={event =>
                                this.updateField(index, {
                                    type: event.target.value
                                })
                            }
                        >
                            {ZEX_COMMAND_FIELD_TYPES.map(type => (
                                <option key={type} value={type}>
                                    {type}
                                </option>
                            ))}
                        </select>
                    </td>
                    <td className="text-center">
                        <input
                            type="checkbox"
                            className="form-check-input"
                            checked={field.bigEndian}
                            onChange={event =>
                                this.updateField(index, {
                                    bigEndian: event.target.checked
                                })
                            }
                        />
                    </td>
                    <td>
                        <select
                            className="form-select"
                            value={field.source}
                            onChange={event =>
                                this.updateField(index, {
                                    source: event.target.value
                                })
                            }
                        >
                            {ZEX_COMMAND_FIELD_SOURCES.map(source => (
                                <option key={source} value={source}>
                                    {zexCommandFieldSourceLabel(source)}
                                </option>
                            ))}
                        </select>
                    </td>
                    <td>
                        {field.source == "variable" ? (
                            <select
                                className="form-select"
                                value={field.variable}
                                onChange={event =>
                                    this.updateField(index, {
                                        variable: event.target.value
                                    })
                                }
                            >
                                <option value="" />
                                {getZexGlobalVariableNames(
                                    this.context.project
                                ).map(item => (
                                    <option
                                        key={item.id as string}
                                        value={item.id as string}
                                    >
                                        {item.label}
                                    </option>
                                ))}
                            </select>
                        ) : field.source == "const" ? (
                            <input
                                className="form-control"
                                value={field.value}
                                onChange={event =>
                                    this.updateField(index, {
                                        value: event.target.value
                                    })
                                }
                            />
                        ) : field.source == "widget" ? (
                            <select
                                className="form-select"
                                value={field.widget}
                                onChange={event =>
                                    this.updateField(index, {
                                        widget: event.target.value
                                    })
                                }
                            >
                                <option value="" />
                                {getZexProjectWidgetNames(
                                    this.context.project
                                ).map(item => (
                                    <option
                                        key={item.id as string}
                                        value={item.id as string}
                                    >
                                        {item.label}
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <span className="text-muted">
                                {zexCommandFieldSourceLabel(field.source)}
                            </span>
                        )}
                    </td>
                    <td>
                        <IconAction
                            title={_("zex.command.field.remove", "Remove field")}
                            icon="material:delete"
                            iconSize={16}
                            onClick={() => this.removeField(index)}
                        />
                    </td>
                </tr>
            );
        }

        /** 帧头提示：合法就显示字节，非法就说明原因 */
        frameHeaderHint = () => {
            const result = this.frameHeaderCheck();
            if (!result.valid) {
                return result.error;
            }
            const bytes = (result.bytes || []).map(b =>
                b.toString(16).toUpperCase().padStart(2, "0")
            );
            return _("zex.command.frameHeader.ok", "帧头字节：") + bytes.join(" ");
        };

        /** 帧头字节数；帧头还没填好时按 0 算 */
        frameHeaderBytes = () => {
            const result = this.frameHeaderCheck();
            return result.valid ? (result.bytes || []).length : 0;
        };

        /** 校验提示：参与校验的范围，以及帧头是否参与 */
        checksumHint = () => {
            if (this.checksum == "none") {
                return _(
                    "zex.command.checksum.off",
                    "未启用校验，帧里没有校验字节。"
                );
            }

            const headerBytes = this.frameHeaderBytes();
            const cov = zexCommandChecksumCoverage(
                headerBytes,
                this.checksumStart,
                this.checksumLen
            );

            const rangeText =
                cov.length === 0
                    ? _("zex.command.checksum.rangeAll", "整帧（去掉校验字节）")
                    : _("zex.command.checksum.range", "第 {0} ~ {1} 字节")
                          .replace("{0}", String(cov.start))
                          .replace("{1}", String(cov.start + cov.length - 1));

            let headerText: string;
            if (headerBytes === 0) {
                headerText = "";
            } else if (cov.headerIn) {
                headerText = _(
                    "zex.command.checksum.headerIn",
                    "帧头（{0} 字节）参与校验。"
                ).replace("{0}", String(headerBytes));
            } else if (cov.headerPartial) {
                headerText = _(
                    "zex.command.checksum.headerPartial",
                    "帧头只有前 {0} 字节参与校验（半截，通常是填错了）。"
                ).replace("{0}", String(cov.headerCovered));
            } else {
                headerText = _(
                    "zex.command.checksum.headerOut",
                    "帧头不参与校验。"
                );
            }

            const sizeText = zexCommandChecksumSize(this.checksum);
            const posText =
                this.checksumPos < 0
                    ? _("zex.command.checksum.posTail", "校验字节（{0} 字节）放在帧尾。").replace(
                          "{0}",
                          String(sizeText)
                      )
                    : _(
                          "zex.command.checksum.posAt",
                          "校验字节（{0} 字节）放在第 {1} 字节。"
                      )
                          .replace("{0}", String(sizeText))
                          .replace("{1}", String(this.checksumPos));

            return (
                _("zex.command.checksum.current", "当前参与校验的范围：") +
                rangeText +
                "；" +
                headerText +
                posText
            );
        };

        render() {
            return (
                <Dialog
                    modal={true}
                    backdrop="static"
                    size="large"
                    title={
                        this.props.command
                            ? _("zex.command.dialog.edit", "Edit command")
                            : _("zex.command.dialog.add", "Add command")
                    }
                    okEnabled={this.okEnabled}
                    onOk={this.onOk}
                    onCancel={this.props.onCancel}
                >
                    <PropertyList>
                        <TextInputProperty
                            name={_("zex.command.name", "Name")}
                            value={this.name}
                            onChange={action((value: string) => {
                                this.name = value;
                            })}
                        />
                        <TextInputProperty
                            name={_("zex.command.frameHeader", "Frame header")}
                            value={this.frameHeader}
                            onChange={action((value: string) => {
                                this.frameHeader = value
                                    .replace(/\s+/g, "")
                                    .toUpperCase();
                            })}
                        />
                        <div className="text-muted small">
                            {this.frameHeaderHint()}
                        </div>
                        <SelectProperty
                            name={_("zex.command.direction", "Direction")}
                            value={this.direction}
                            onChange={action((value: string) => {
                                this.direction = value;
                            })}
                        >
                            {ZEX_COMMAND_DIRECTIONS.map(direction => (
                                <option key={direction} value={direction}>
                                    {zexCommandDirectionLabel(direction)}
                                </option>
                            ))}
                        </SelectProperty>
                        <TextInputProperty
                            name={_("zex.command.description", "Description")}
                            value={this.description}
                            onChange={action((value: string) => {
                                this.description = value;
                            })}
                        />
                    </PropertyList>

                    <PropertyList>
                        <SelectProperty
                            name={_("zex.command.checksum", "Checksum")}
                            value={this.checksum}
                            onChange={action((value: string) => {
                                this.checksum = value;
                            })}
                        >
                            {ZEX_COMMAND_CHECKSUMS.map(checksum => (
                                <option key={checksum} value={checksum}>
                                    {zexCommandChecksumLabel(checksum)}
                                </option>
                            ))}
                        </SelectProperty>
                        <NumberInputProperty
                            name={_("zex.command.checksumPos", "Checksum position")}
                            value={this.checksumPos}
                            min={-1}
                            onChange={action((value: number) => {
                                this.checksumPos = value;
                            })}
                        />
                        <NumberInputProperty
                            name={_("zex.command.checksumStart", "Checksum start")}
                            value={this.checksumStart}
                            min={0}
                            onChange={action((value: number) => {
                                this.checksumStart = value;
                            })}
                        />
                        <NumberInputProperty
                            name={_("zex.command.checksumLen", "Checksum length")}
                            value={this.checksumLen}
                            min={0}
                            onChange={action((value: number) => {
                                this.checksumLen = value;
                            })}
                        />
                        <div className="text-muted small">
                            {_(
                                "zex.command.checksum.hint",
                                "校验字节位置 -1 表示放在帧尾；参与校验的起始偏移与长度都从帧头的第一个字节开始算，长度 0 表示整帧（校验字节本身除外）"
                            )}
                        </div>
                        <div className="text-muted small">
                            {this.checksumHint()}
                        </div>
                    </PropertyList>

                    <div className="d-flex align-items-center justify-content-between mt-3 mb-1">
                        <b>{_("zex.command.fields", "Payload fields")}</b>
                        <IconAction
                            title={_("zex.command.field.add", "Add field")}
                            icon="material:add"
                            iconSize={16}
                            onClick={this.addField}
                        />
                    </div>

                    <table className="table table-sm">
                        <thead>
                            <tr>
                                <th>{_("zex.command.field.name", "Name")}</th>
                                <th>{_("zex.command.field.type", "Type")}</th>
                                <th className="text-center">
                                    {_("zex.command.field.bigEndian", "Big endian")}
                                </th>
                                <th>
                                    {zexNormalizeDirection(this.direction) ==
                                    "input"
                                        ? _("zex.command.field.target", "Target")
                                        : _("zex.command.field.source", "Source")}
                                </th>
                                <th>{_("zex.command.field.value", "Value")}</th>
                                <th />
                            </tr>
                        </thead>
                        <tbody>
                            {this.fields.map((field, index) =>
                                this.renderFieldRow(field, index)
                            )}
                        </tbody>
                    </table>
                </Dialog>
            );
        }
    }
);

////////////////////////////////////////////////////////////////////////////////

export function showZexCommandDialog(
    projectStore: ProjectStore,
    command: ZexCommand | undefined,
    onOk: (command: ZexCommand) => void,
    onCancel: () => void
) {
    showDialog(
        <ProjectContext.Provider value={projectStore}>
            <ZexCommandDialog
                command={command}
                onOk={onOk}
                onCancel={onCancel}
            />
        </ProjectContext.Provider>
    );
}

/** 新建指令：取消时 reject(undefined)，addItem 会静默当作取消 */
export function showNewZexCommandDialog(
    projectStore: ProjectStore
): Promise<ZexCommand> {
    return new Promise<ZexCommand>((resolve, reject) => {
        showZexCommandDialog(projectStore, undefined, resolve, () => reject());
    });
}
