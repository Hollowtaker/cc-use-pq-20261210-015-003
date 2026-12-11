# 纸本读本离线导览台

这套工具供展陈值守台查阅随纸本发行的数字资料。每个印刷版登记页码范围、正文和辅助条目，并保存一份能够在另一台终端打不开外部资料时独立重验的凭据。样本使用虚构的章节和合成媒体字节。

用 `npm run build` 编译，`npm test` 执行测试，`npm run acceptance` 依次跑双卷交付、坏媒体隔离、异地复核与两处入口小件演练（也可分别用 `npm run acceptance:baseline`、`npm run acceptance:dispatch`）。运行 `node dist/src/main.js help` 查看各命令。除终端输出或指定的结果文件之外，各命令只读取本机材料。

## 版次和卷册

版面清单由 revision、volumes、starts 组成。卷册登记 label 和 owner。入口登记 marker、from、through、main 和 supporting。页码起止均包含，版内范围不能相交。main 应是一个章节，supporting 可列图注或媒体，并能引用另一卷。引用含 volume、key、kind 和原始内容的十六进制摘要。

`make-volume` 用带 revision 和 entries 的 JSON 创建卷册。每个条目需要 key、kind、file。kind 为 chapter、caption 或 media。`inspect` 核对卷册目录和区段，能够在知道后续边界时继续检查后面的条目。`catalog` 将印刷索引与实际收到的卷册核对。来件清单是含 label、owner、file 的数组。仅章节可读或章节也不可用会分开显示。

## 读者查询和导览

`issue` 选取可读章节的入口，并把版面、实际来件与验收结果写入离线凭据。`verify` 重新读取原件并复算。`lookup` 按纸本版次和页码或入口查找。`read` 阅读可辨认的正文与图注，`media` 导出经核验的媒体条目。用 `range` 查页区间，用 `compare` 对照两个印刷版，用 `station` 给指定值守点整理本段可读和缺件范围。

## 按入口发小件（GSP1）

学校只验收同一印次的两个纸本入口，而库房整包常含大量与入口无关的旁支卷册。`small-pack EDITION PARCELS REQUEST OUTPUT` 从同组整包中按一个申请入口的闭包（主章节、图注、跨卷影像）抽取条目，按来源卷重新打成裁剪卷，连同申请目录与整包清单封成一份 GSP1 小件；申请 JSON 为 `{marker,group,omit,policies}`，`omit` 列出要从本份交接挪走的 `volume/key`，`policies` 把条目标成 `required`（导览必需）或 `reference`（本站仅供参考）。版面链接也可带 `necessity`；未登记时正文与影像按必需、图注按仅供参考处理。

`small-verify PACKET` 只凭小件字节独立复核（不需要整包、版面源文件或网络）：外层摘要、申请目录复算、裁剪卷摘要、每条资料的归属/类目/内容摘要，并给出 `access`：`complete`（必需件齐备）、`text-open`（仅缺仅供参考图注，正文可开放阅读）、`record-only`（缺导览必需影像，正文与图注可读但只能用 `reading-record PACKET OBSERVER OUTPUT [AT_MS]` 登记阅读，`small-media` 拒绝导出）、`blocked`（主章节不可核验）。报告同时给出 `withinThreeQuarters`：小件字节不超过登记同组整包的四分之一（即至少少传四分之三），以及 `scope` 中夹带未选入口正文的硬拒绝。`small-read PACKET` 读正文与已核验图注，`small-media PACKET VOLUME KEY OUTPUT` 导出媒体。

两份相似目录某项归属不同时，`catalog-check EXPECTED RECEIVED`（或 `small-verify` 报告里的 `catalog`）按条号/类目跨卷对照并判定：`makeup`（版次与摘要一致、仅卷或值守台归属不同的本版补交，可接受）、`wrong-edition`（卷内版号与申请印次不符的错版）、`corrupt`（条目摘要/校验失败的损坏），另有 `content-mismatch` 与 `missing`。旧的 GPR1 整包凭据格式不变，`verify OLD.gpr` 与统一路由器 `openCredential` 继续打开已发行凭据。端到端演练见 `examples/dispatch-acceptance.ts`（`npm run acceptance:dispatch`）。

合成短片也可以用 `make-film` 组织成可按时间查验的片段。每个片段登记 starts、ends、file，时间使用毫秒。导览场次通过 `plan-tour` 结合时间预算和站点可用性排定，`visit` 核对在场记录。只有符合场次安排的完整到访才可由 `issue-tour` 出具独立复查凭据。

## 注释和主题索引

每条临时注释附印刷版号、入口、原章节摘要和实际说明文件。用 `annotations` 确认注释是否适用于当前导览。主题列表可分别核对章节、图注和有效注释里的实际词条。`topic` 查询已核对的主题，不会从找不到章节的入口借用另一版文字。摘要用于校验来件的一致性。
