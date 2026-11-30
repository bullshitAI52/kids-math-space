# 数学站付费层（math-pay.js）部署说明

2026-12-01 给 VPS 上的小孩数学站（http://107.172.32.153:8808/）加的独立付费脚本，
与背单词工具箱版的 xpay.js 同一套路：不改空间本体，只在部署层注入。

- 文件：`math-pay.js` 放在 VPS `/opt/kids-math/app/client/dist/`，dist/index.html 末尾
  加一行 `<script src="/math-pay.js"></script>` 引用（原 index.html 备份在服务器
  /root/frontend-backup-mathpay-20261201/）。
- 账号：PocketBase（:8090）users 集合，与背单词共用；注册/登录都在浏览器端直连 PB。
- 会员：PB 新增集合 `memberships`（user/product/orderId/payNum/email），规则为
  只能看/建自己的记录。付款确认后前端自动写入 product='math' 的一条。
- 白名单：zwm64920093@gmail.com、64920093@qq.com 登录即会员（脚本内常量）。
- 免费额度（WEIMING 2026-12-01 定）：每个分类只免费第一张（按卡片上的分类标签
  判定），其余隐藏并显示开通瓷砖；专题卡片对非会员一律拦截点击。
- 支付：XPay 经 http://107.172.32.153/xpay-api/（nginx 反代 :8888，已给
  Origin http://107.172.32.153:8808 加 CORS 响应头，nginx 配置备份
  /root/nginx-default-backup-mathpay-20261201.conf）。价格 ¥5（XPay 最低额）。
- 注意：XPay 默认 01:00–08:00 定时关闭，夜间建单会被拒（提示「暂停支付测试」），
  早上 8 点后正常。GitHub Pages 版未加付费层（https 页面调 http 接口会被浏览器拦）。
