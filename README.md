# 来图核对助手

制造业接单前的技术评审工具。把客户来图（工程图 PDF）、三维数模（STEP）和报价表（Excel）放在一起：

- 自动抽取图号、版本、单位、计算重量、材料、表面处理、带公差的孔径、标准件、引用规范等字段；
- 三份文件逐项对照，把对不上的地方用红笔圈在图纸上，每条结论都能点回出处（图纸位置、STEP 实体号、Excel 单元格）；
- 生成给客户的英文确认问题、给报价工程师的内部问题，以及 ERP 录入字段。

纯规则，不调用大模型；纯静态页面，没有后端。拖进去的文件只在浏览器里解析，不会上传到任何地方。

## 公开演示

- 页面自带的 12 个演示零件（DM-50418-01 等）是虚构的：零件号、CAGE 码、规范号（DPS/DPM/DMS）、表处代号、内部文件号都是编的，三份文件由程序生成。可以从页面上的链接下载 `samples/demo-files.zip`，自己拖进去试。

## 评测（v0.1）

| | 结果 |
|---|---|
| 12 个虚构零件：埋入问题 | 16/16 检出 |
| 12 个虚构零件：逐条判定 | 203/204 与预设答案一致（差的 1 条复核后是预设答案漏了） |
| 12 个虚构零件：字段抽取 | 312/312 |

评测覆盖虚构用例预设的场景。实际来图的表现需要用不同来源、不同 CAD 导出的图纸另行验证。PDF 解析依赖图纸中的文字层。

## 发布到 GitHub Pages

1. 在 GitHub 新建一个仓库。
2. 把这个文件夹里的全部内容上传到仓库根目录：`index.html`、`README.md`、`.nojekyll`、`vendor/` 文件夹、`samples/` 文件夹。网页上传时 `.nojekyll` 是隐藏文件，Mac 上在访达里按 Command＋Shift＋句号可以显示出来；网页上传可以直接把整个文件夹拖进去，子文件夹会保留。
3. 仓库 Settings → Pages → Build and deployment，Source 选 “Deploy from a branch”，分支选 `main`，目录选 `/ (root)`，保存。
4. 一两分钟后访问 `https://<你的用户名>.github.io/<仓库名>/`。

用命令行的话：

```bash
cd 这个文件夹
git init && git add -A && git commit -m "来图核对助手 v0.1"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

## 文件

| 路径 | 内容 |
|---|---|
| `index.html` | 整个应用：页面、核对引擎（17 条规则）、12 个演示零件的压缩数据、评测汇总 |
| `vendor/` | PDF.js 3.11.174、SheetJS 0.18.5，随仓库一起托管，不依赖外部 CDN；许可证见 `vendor/LICENSES.md` |
| `samples/demo-files.zip` | 12 套演示文件和用例说明 |
| `.nojekyll` | 让 GitHub Pages 原样发布文件 |

页面字体从 Google Fonts 加载；加载不到时自动用系统字体，不影响使用。
