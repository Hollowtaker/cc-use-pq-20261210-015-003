# 纸本读本离线导览台

这套工具供展陈值守台查阅随纸本发行的数字资料。每个印刷版登记页码范围、正文和辅助条目，并保存一份能够在另一台终端打不开外部资料时独立重验的凭据。样本使用虚构的章节和合成媒体字节。

用 `npm run build` 编译，`npm test` 执行测试，`npm run acceptance` 跑双卷交付、坏媒体隔离和异地复核。运行 `node dist/src/main.js help` 查看各命令。除终端输出或指定的结果文件之外，各命令只读取本机材料。

## 版次和卷册

版面清单由 revision、volumes、starts 组成。卷册登记 label 和 owner。入口登记 marker、from、through、main 和 supporting。页码起止均包含，版内范围不能相交。main 应是一个章节，supporting 可列图注或媒体，并能引用另一卷。引用含 volume、key、kind 和原始内容的十六进制摘要。

`make-volume` 用带 revision 和 entries 的 JSON 创建卷册。每个条目需要 key、kind、file。kind 为 chapter、caption 或 media。`inspect` 核对卷册目录和区段，能够在知道后续边界时继续检查后面的条目。`catalog` 将印刷索引与实际收到的卷册核对。来件清单是含 label、owner、file 的数组。仅章节可读或章节也不可用会分开显示。

## 读者查询和导览

`issue` 选取可读章节的入口，并把版面、实际来件与验收结果写入离线凭据。`verify` 重新读取原件并复算。`lookup` 按纸本版次和页码或入口查找。`read` 阅读可辨认的正文与图注，`media` 导出经核验的媒体条目。用 `range` 查页区间，用 `compare` 对照两个印刷版，用 `station` 给指定值守点整理本段可读和缺件范围。

合成短片也可以用 `make-film` 组织成可按时间查验的片段。每个片段登记 starts、ends、file，时间使用毫秒。导览场次通过 `plan-tour` 结合时间预算和站点可用性排定，`visit` 核对在场记录。只有符合场次安排的完整到访才可由 `issue-tour` 出具独立复查凭据。

## 注释和主题索引

每条临时注释附印刷版号、入口、原章节摘要和实际说明文件。用 `annotations` 确认注释是否适用于当前导览。主题列表可分别核对章节、图注和有效注释里的实际词条。`topic` 查询已核对的主题，不会从找不到章节的入口借用另一版文字。摘要用于校验来件的一致性。
