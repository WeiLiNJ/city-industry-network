# 中国城市主导产业 · 产业关联网络

地级市尺度的交互网页：左侧中国地图按城市着色，点击任一城市后展示该城市的四位码产业关联网络，可切换年份、关联度门槛、城市经济复杂度与产业技术复杂度。

- 数据范围：1998—2012 年，336 个地级及以上城市 × 416 个四位码制造业
- 纯静态站点：无后端、无数据库、不调用任何外部 API
- 页面内的「方法与口径」按钮里有完整的方法与取值说明

## 目录

```
index.html        页面入口
style.css         样式
app.js            全部前端逻辑（地图、网络、交互）
data/geo.js       地级行政区划边界（Albers 等积圆锥投影）
data/data.js      RCA 分类位图、量化 RCA、逐年 φ 矩阵、城市与产业复杂度
.nojekyll         让 GitHub Pages 跳过 Jekyll 构建，加快部署
```

## 本地预览

不要直接双击 `index.html`（也能打开，但用 HTTP 更接近线上环境）：

```bash
python -m http.server 8080
# 然后浏览器打开 http://localhost:8080
```

## 发布到 GitHub Pages

前提：仓库必须是 **Public**（GitHub Pages 对私有仓库需要付费账号）。

### 1. 在 GitHub 新建仓库

打开 <https://github.com/new>，填仓库名（例如 `city-industry-network`），可见性选 **Public**，
**不要**勾选 “Add a README file”（否则首次 push 会冲突）。

### 2. 在本目录执行

本目录已经预置了 Git 仓库并完成首次暂存（`publish/.git`），因此可以跳过 `git init` 与 `git add .`：

```bash
# 只需配置一次身份（如果本机还没配过）
git config --global user.name  "你的名字"
git config --global user.email "你的邮箱"

git commit -m "city industry network: initial publish"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

如果本目录没有 `.git`（例如你把它删掉了），从零开始用这一段：

```bash
git init
git add .
git commit -m "city industry network: initial publish"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

### 3. 开启 Pages

仓库页 → **Settings** → 左侧 **Pages** → Source 选 **Deploy from a branch** →
Branch 选 `main`、目录选 `/ (root)` → **Save**。

等 1～2 分钟，访问：

```
https://<你的用户名>.github.io/<仓库名>/
```

### 4. 如果想让地址就是 `https://<你的用户名>.github.io`

把仓库名改成 `<你的用户名>.github.io`，其余步骤相同。

## 更新内容

改完本地文件后，重新生成发布目录并推送：

```powershell
# 在工作区的 build 目录下执行，刷新 ..\publish 里的站点文件
powershell -ExecutionPolicy Bypass -File build\publish\make_publish.ps1
cd ..\publish
git add -A
git commit -m "update"
git push
```

## 常见问题

**首次打开比较慢。** 站点共约 7.3 MB，其中 `data/data.js` 占 6.8 MB（内嵌了 15 年 × 336 城 × 416 产业的量化 RCA 值、逐年 φ 矩阵与复杂度）。GitHub Pages 会做压缩传输，实际下行约 3.4 MB。桌面宽带无感，手机端首次打开需要几秒。若要更快，可以把“连线随年份”的逐年 φ 矩阵与量化 RCA 改成按需加载，首屏可压到 1 MB 量级。

**页面空白或图表不出来。** 按 F12 看 Console：
- 404 报错通常是文件没传全（`data/geo.js`、`data/data.js` 必须存在）；
- 路径大小写敏感，文件名不要改。

**地图合规。** 站点包含中国国界线与南海诸岛示意，公开传播按《地图管理条例》需经审核取得审图号；若用于公开网站，建议换用自然资源部标准地图服务的底图并走审图流程。内部或小范围分享一般不受此限，具体请与所在单位确认。

**不要把原始数据一起传上去。** 仓库只放本目录（`index.html` / `style.css` / `app.js` / `data/`）即可；
`rca_1998.xlsx … rca_2012.xlsx` 与两个复杂度 xlsx 属于底表，可能涉及数据授权，不要放进公开仓库。
