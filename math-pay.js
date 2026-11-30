(function () {
  if (document.getElementById('mp-bar')) return;

  var PB = 'http://107.172.32.153:8090';
  var XPAY_API = 'http://107.172.32.153/xpay-api';
  var XPAY_PAGE = 'http://107.172.32.153:8888/wechat';
  var PRODUCT = 'math';
  var WHITELIST = ['zwm64920093@gmail.com', '64920093@qq.com'];
  var LS_AUTH = 'mathAuthV1', LS_ORDER = 'mathOrderV1';

  /* ---------- state ---------- */
  function loadAuth() { try { return JSON.parse(localStorage.getItem(LS_AUTH) || 'null'); } catch (e) { return null; } }
  function saveAuth(a) { try { a ? localStorage.setItem(LS_AUTH, JSON.stringify(a)) : localStorage.removeItem(LS_AUTH); } catch (e) {} }
  function loadOrder() { try { return JSON.parse(localStorage.getItem(LS_ORDER) || 'null'); } catch (e) { return null; } }
  function saveOrder(o) { try { o ? localStorage.setItem(LS_ORDER, JSON.stringify(o)) : localStorage.removeItem(LS_ORDER); } catch (e) {} }
  var auth = loadAuth();
  var member = false;
  var memberChecked = false;

  function isWhitelisted() { return !!(auth && WHITELIST.indexOf((auth.email || '').toLowerCase()) >= 0); }

  /* ---------- PocketBase ---------- */
  function pb(path, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    if (auth && auth.token) headers['Authorization'] = auth.token;
    return fetch(PB + path, { method: opts.method || 'GET', headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined })
      .then(function (r) {
        if (r.status === 401 && auth) { auth = null; saveAuth(null); member = false; refreshBar(); applyGate(); }
        return r.json().then(function (d) { return { status: r.status, data: d }; });
      });
  }
  function pbLogin(email, pw) {
    return fetch(PB + '/api/collections/users/auth-with-password', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identity: email, password: pw })
    }).then(function (r) { return r.json().then(function (d) { return { status: r.status, data: d }; }); });
  }
  function checkMembership() {
    if (!auth) { member = false; memberChecked = true; return Promise.resolve(false); }
    if (isWhitelisted()) { member = true; memberChecked = true; return Promise.resolve(true); }
    return pb('/api/collections/memberships/records?filter=' + encodeURIComponent("user='" + auth.id + "'&&product='" + PRODUCT + "'"))
      .then(function (res) {
        member = !!(res.data && res.data.items && res.data.items.length > 0);
        memberChecked = true;
        return member;
      })
      .catch(function () { memberChecked = true; return member; });
  }
  function recordMembership(order) {
    if (!auth) return Promise.resolve();
    return checkMembership().then(function (m) {
      if (m) return;
      return pb('/api/collections/memberships/records', {
        method: 'POST',
        body: { user: auth.id, product: PRODUCT, orderId: String(order.orderId || ''), payNum: String(order.payNum || ''), email: auth.email }
      });
    });
  }

  /* ---------- XPay ---------- */
  function setCookie(k, v) { document.cookie = k + '=' + encodeURIComponent(v) + '; path=/; max-age=1800'; }
  function checkState(id, cb) {
    fetch(XPAY_API + '/pay/state/' + id).then(function (r) { return r.json(); })
      .then(function (s) { cb(!!(s && s.success && (s.result === 1 || s.result === '1'))); })
      .catch(function () { cb(false); });
  }

  /* ---------- UI: top bar ---------- */
  var bar = document.createElement('div');
  bar.id = 'mp-bar';
  bar.style.cssText = 'position:fixed;top:10px;right:10px;z-index:40;display:flex;gap:8px;align-items:center;font-size:13px';
  document.body.appendChild(bar);

  function refreshBar() {
    bar.innerHTML = '';
    function mkBtn(text, bg, fn) {
      var b = document.createElement('button');
      b.textContent = text;
      b.style.cssText = 'border:none;border-radius:16px;padding:7px 13px;cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.18);background:' + bg + ';color:#fff;font-size:13px';
      b.onclick = fn;
      return b;
    }
    bar.appendChild(mkBtn('使用说明', '#6b7280', function () { openModal('help'); }));
    if (!auth) {
      bar.appendChild(mkBtn('登录 / 注册', '#f59e0b', function () { openModal('auth'); }));
    } else {
      var tag = document.createElement('span');
      tag.textContent = auth.email + (member ? ' · 完整版 ✓' : '');
      tag.style.cssText = 'background:rgba(255,255,255,.94);border-radius:16px;padding:7px 11px;color:#333;box-shadow:0 2px 10px rgba(0,0,0,.12);max-width:46vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      bar.appendChild(tag);
      if (!member) bar.appendChild(mkBtn('开通完整版 ¥5', '#07c160', function () { openModal('plan'); }));
      bar.appendChild(mkBtn('退出', '#9ca3af', function () {
        auth = null; saveAuth(null); member = false; refreshBar(); applyGate();
      }));
    }
  }

  /* ---------- UI: modal ---------- */
  var mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.45);display:none;align-items:center;justify-content:center';
  var card = document.createElement('div');
  card.style.cssText = 'background:#fff;color:#222;width:min(92vw,360px);max-height:86vh;overflow:auto;border-radius:14px;padding:20px 18px;font-size:14px;line-height:1.65;box-shadow:0 10px 40px rgba(0,0,0,.3)';
  mask.appendChild(card);
  document.body.appendChild(mask);
  mask.addEventListener('click', function (e) { if (e.target === mask) closeModal(); });

  var pollTimer = null;
  function stopPoll() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
  function closeModal() { mask.style.display = 'none'; stopPoll(); }
  function openModal(view, data) {
    mask.style.display = 'flex';
    if (view === 'help') renderHelp();
    else if (view === 'auth') renderAuth();
    else if (view === 'plan') renderPlan();
    else if (view === 'waiting') renderWaiting(data);
    else if (view === 'member') renderMember();
  }
  function openPayFlow() {
    if (member) { openModal('member'); return; }
    if (!auth) { openModal('auth'); return; }
    var o = loadOrder();
    if (o && o.orderId) {
      checkState(o.orderId, function (paid) {
        if (paid) { recordMembership(o).then(function () { member = true; refreshBar(); applyGate(); openModal('member'); }); }
        else openModal('waiting', o);
      });
      return;
    }
    openModal('plan');
  }

  function errLine() { return '<div class="mp-msg" style="color:#d44d44;min-height:20px;font-size:13px;margin-top:6px"></div>'; }
  function input(cls, type, ph) {
    return '<input class="' + cls + '" type="' + type + '" placeholder="' + ph + '" style="width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #ccc;border-radius:8px;font-size:14px;margin-bottom:8px">';
  }
  function bigBtn(cls, text, bg) {
    return '<button class="' + cls + '" style="width:100%;background:' + bg + ';color:#fff;border:none;border-radius:10px;padding:12px;font-size:15px;cursor:pointer;margin-top:4px">' + text + '</button>';
  }
  function cancelBtn() {
    return '<button class="mp-cancel" style="width:100%;background:none;border:none;color:#888;padding:10px;font-size:13px;cursor:pointer">取消</button>';
  }

  function renderHelp() {
    card.innerHTML =
      '<div style="font-size:17px;font-weight:700;margin-bottom:8px">使用说明</div>' +
      '<div style="font-size:13.5px;line-height:1.8;color:#333">' +
      '<b>这个站是干嘛的</b><br>给孩子看的数学知识卡片墙：88 张知识卡（每张配 3 道练习），还有专题教程和《漫画数学王》。<br>' +
      '<b>要注册吗</b><br>点右上角「登录 / 注册」，填邮箱和密码就行，免费。和背单词是同一个账号，注册一次两个站都能用。<br>' +
      '<b>不花钱能看多少</b><br>每个分类的第一张卡免费看，专题和其余卡片要开通完整版。<br>' +
      '<b>怎么开通完整版（¥5）</b><br>1. 先登录<br>2. 点「开通完整版 ¥5」，会打开付款页<br>3. 微信扫码付 5 元，<b>备注里填上你的订单标识号</b>（付款页和等待框里都有）<br>4. 站长在邮箱里确认收款后自动开通，一般几分钟。开通跟账号走，换设备登录这个账号还是会员。<br>' +
      '<b>付了钱没开通？</b><br>先等几分钟，在等待框点「刷新状态」；还不行，把你的订单标识号发给站长：QQ 邮箱 64920093@qq.com。<br>' +
      '<b>凌晨付不了款？</b><br>收款系统每天凌晨 1 点到早上 8 点休息，那段时间建不了单，白天再来就行。<br>' +
      '</div>' + bigBtn('mp-ok', '知道了', '#07c160');
    card.querySelector('.mp-ok').onclick = closeModal;
  }

  function renderAuth() {
    var mode = 'login';
    card.innerHTML =
      '<div style="font-size:17px;font-weight:700;margin-bottom:4px">登录 / 注册</div>' +
      '<div style="color:#888;font-size:12px;margin-bottom:10px">和背单词用同一个账号，注册一次两个站都能用。开通完整版跟账号走，换设备登录不丢。</div>' +
      input('mp-email', 'email', '邮箱') + input('mp-pw', 'password', '密码（至少 8 位）') +
      errLine() + bigBtn('mp-go', '登录', '#f59e0b') +
      '<button class="mp-switch" style="width:100%;background:none;border:none;color:#2563eb;padding:10px;font-size:13px;cursor:pointer">没有账号？点这里注册</button>' + cancelBtn();
    card.querySelector('.mp-cancel').onclick = closeModal;
    var go = card.querySelector('.mp-go'), sw = card.querySelector('.mp-switch'), msg = card.querySelector('.mp-msg');
    sw.onclick = function () {
      mode = mode === 'login' ? 'register' : 'login';
      go.textContent = mode === 'login' ? '登录' : '注册并登录';
      sw.textContent = mode === 'login' ? '没有账号？点这里注册' : '已有账号？点这里登录';
      msg.textContent = '';
    };
    go.onclick = function () {
      var email = card.querySelector('.mp-email').value.trim();
      var pw = card.querySelector('.mp-pw').value;
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { msg.textContent = '先填一个正确的邮箱。'; return; }
      if (pw.length < 8) { msg.textContent = '密码至少 8 位。'; return; }
      go.disabled = true; go.textContent = '请稍候…';
      function done(res) {
        if (res.status === 200 && res.data.token) {
          auth = { token: res.data.token, id: res.data.record.id, email: res.data.record.email };
          saveAuth(auth);
          checkMembership().then(function () {
            refreshBar(); applyGate();
            if (member) openModal('member'); else openModal('plan');
          });
        } else {
          msg.textContent = (res.data && res.data.message) ? ('失败：' + res.data.message) : '登录失败，检查邮箱和密码。';
          go.disabled = false; go.textContent = mode === 'login' ? '登录' : '注册并登录';
        }
      }
      if (mode === 'login') {
        pbLogin(email, pw).then(done).catch(function (e) { msg.textContent = '出错：' + e.message; go.disabled = false; });
      } else {
        fetch(PB + '/api/collections/users/records', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: email, password: pw, passwordConfirm: pw })
        }).then(function (r) {
          return r.json().then(function (d) {
            if (r.status === 200 || r.status === 201) { pbLogin(email, pw).then(done); }
            else { msg.textContent = '注册失败：' + (d.message || '这个邮箱可能已注册，试试直接登录'); go.disabled = false; go.textContent = '注册并登录'; }
          });
        }).catch(function (e) { msg.textContent = '出错：' + e.message; go.disabled = false; });
      }
    };
  }

  function renderPlan() {
    card.innerHTML =
      '<div style="font-size:17px;font-weight:700;margin-bottom:6px">开通数学完整版</div>' +
      '<table style="width:100%;border-collapse:collapse;font-size:13px;margin:8px 0">' +
      '<tr style="background:#f5f5f5"><th style="text-align:left;padding:6px 8px">权益</th><th style="padding:6px 8px">免费版</th><th style="padding:6px 8px">完整版</th></tr>' +
      '<tr><td style="padding:6px 8px">知识卡片</td><td style="text-align:center">每个分类第一张</td><td style="text-align:center">全部</td></tr>' +
      '<tr style="background:#fafafa"><td style="padding:6px 8px">专题教程 / 漫画数学</td><td style="text-align:center">—</td><td style="text-align:center">✓</td></tr>' +
      '<tr><td style="padding:6px 8px">换设备</td><td style="text-align:center">—</td><td style="text-align:center">登录即恢复</td></tr>' +
      '</table>' +
      '<div style="margin:8px 0">价格：<b style="color:#d44d44;font-size:16px">¥5</b></div>' +
      '<div style="color:#888;font-size:12px;margin-bottom:10px">一次性购买，不自动续费。付款后站长在邮件里人工确认收款，确认后自动开通，一般几分钟。开通绑定当前登录账号：' + (auth ? auth.email : '') + '</div>' +
      errLine() + bigBtn('mp-go', '去支付 ¥5', '#07c160') + cancelBtn();
    card.querySelector('.mp-cancel').onclick = closeModal;
    var msg = card.querySelector('.mp-msg');
    card.querySelector('.mp-go').onclick = function () {
      var goBtn = card.querySelector('.mp-go');
      goBtn.disabled = true; goBtn.textContent = '正在创建订单…';
      var body = new URLSearchParams({
        nickName: '数学会员', money: '5.00', email: auth.email, payType: 'Wechat',
        custom: 'true', info: '数学完整版', mobile: 'false', device: navigator.userAgent
      });
      fetch(XPAY_API + '/pay/add', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString() })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d.success) { msg.textContent = '建单失败：' + (d.message || '未知错误') + '（同一网络两分钟内只能建一单，稍等再试）'; goBtn.disabled = false; goBtn.textContent = '去支付 ¥5'; return; }
          var o = { orderId: d.result.id, payNum: d.result.payNum, email: auth.email };
          saveOrder(o);
          setCookie('payId', o.orderId); setCookie('payNum', o.payNum);
          setCookie('picName', 'custom'); setCookie('money', '5.00'); setCookie('time', Date.now());
          window.open(XPAY_PAGE, '_blank');
          renderWaiting(o);
        })
        .catch(function (e) { msg.textContent = '建单出错：' + e.message; goBtn.disabled = false; goBtn.textContent = '去支付 ¥5'; });
    };
  }

  function renderWaiting(o) {
    card.innerHTML =
      '<div style="font-size:17px;font-weight:700;margin-bottom:6px">等待确认</div>' +
      '<div>订单标识号：<b style="color:#d44d44">' + o.payNum + '</b></div>' +
      '<div style="margin-top:6px">已打开支付页：扫码付款时，请在<b>备注里填这个标识号</b>，金额 ¥5。</div>' +
      '<div style="color:#888;font-size:12px;margin-top:8px">站长收到审核邮件、确认到账后会自动开通。着急可以点下面手动刷新。</div>' +
      '<div class="mp-state" style="margin-top:10px">状态：待支付 / 待确认…</div>' +
      bigBtn('mp-refresh', '刷新状态', '#07c160') +
      '<button class="mp-close" style="width:100%;background:none;border:none;color:#888;padding:10px;font-size:13px;cursor:pointer">先关掉，稍后再看</button>';
    card.querySelector('.mp-close').onclick = closeModal;
    function onPaid() {
      stopPoll();
      recordMembership(o).then(function () {
        member = true; saveOrder(null); refreshBar(); applyGate(); renderMember();
      });
    }
    card.querySelector('.mp-refresh').onclick = function () {
      var el = card.querySelector('.mp-state');
      if (el) el.textContent = '状态：查询中…';
      checkState(o.orderId, function (paid) {
        if (paid) onPaid();
        else if (el) el.textContent = '状态：还没确认到，稍等再刷';
      });
    };
    stopPoll();
    var tries = 0;
    pollTimer = setInterval(function () {
      if (++tries > 120) { stopPoll(); return; }
      checkState(o.orderId, function (paid) { if (paid) onPaid(); });
    }, 5000);
  }

  function renderMember() {
    card.innerHTML =
      '<div style="font-size:17px;font-weight:700;margin-bottom:6px">🎉 完整版已开通</div>' +
      '<div style="color:#888;font-size:12px;margin-top:6px">账号 ' + (auth ? auth.email : '') + ' 已是完整版，全部卡片和专题都能看了。换设备用这个账号登录即可恢复。</div>' +
      bigBtn('mp-ok', '好的', '#07c160');
    card.querySelector('.mp-ok').onclick = closeModal;
  }

  /* ---------- gating ---------- */
  function findGrid() { return document.querySelector('main div.grid'); }

  function cardCategory(el) {
    var pill = el.querySelector('span[style*="background-color"]');
    return pill ? pill.textContent.trim() : '__none__';
  }

  function applyGate() {
    var grid = findGrid();
    if (!grid) return;
    var kids = Array.prototype.slice.call(grid.children);
    var tile = document.getElementById('mp-unlock-tile');
    var seenCat = {};
    kids.forEach(function (el) {
      if (el.id === 'mp-unlock-tile') return;
      // 免费规则（WEIMING 2026-12-01 定）：每个分类只免费第一张，其余隐藏
      var cat = cardCategory(el);
      var isFirstOfCat = !seenCat[cat];
      seenCat[cat] = true;
      el.style.display = (!member && !isFirstOfCat) ? 'none' : '';
      // topic lock: capture clicks on cards that carry the 专题 badge
      if (!el.dataset.mpBound) {
        el.dataset.mpBound = '1';
        el.addEventListener('click', function (e) {
          if (member) return;
          if (el.textContent && el.textContent.indexOf('专题') >= 0) {
            e.preventDefault(); e.stopPropagation();
            openPayFlow();
          }
        }, true);
      }
    });
    var hiddenCount = kids.filter(function (el) { return el.id !== 'mp-unlock-tile' && el.style.display === 'none'; }).length;
    if (!member && hiddenCount > 0) {
      if (!tile) {
        tile = document.createElement('div');
        tile.id = 'mp-unlock-tile';
        tile.style.cssText = 'border:3px dashed #f59e0b;border-radius:18px;background:#FFF9F0;color:#333;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:22px 14px;text-align:center;cursor:pointer;min-height:150px';
        tile.innerHTML = '<div style="font-size:30px">🔒</div>' +
          '<div style="font-weight:800;font-size:16px">还有更多卡片和专题</div>' +
          '<div style="color:#888;font-size:13px">每个分类可免费看第一张 · 开通完整版 ¥5 解锁全部</div>' +
          '<div style="background:#07c160;color:#fff;border-radius:999px;padding:8px 18px;font-weight:700;font-size:14px">开通完整版</div>';
        tile.onclick = openPayFlow;
        grid.appendChild(tile);
      }
    } else if (tile) {
      tile.remove();
    }
    // safety net: close a topic viewer if a non-member somehow opened one
    if (!member) {
      var viewer = document.querySelector('div.fixed.inset-0 iframe');
      if (viewer) {
        var closeBtn = document.querySelector('button[aria-label="关闭专题"]');
        if (closeBtn) closeBtn.click();
      }
    }
  }

  var gateQueued = false;
  function queueGate() {
    if (gateQueued) return;
    gateQueued = true;
    setTimeout(function () { gateQueued = false; applyGate(); }, 250);
  }
  new MutationObserver(queueGate).observe(document.body, { childList: true, subtree: true });

  /* ---------- init ---------- */
  refreshBar();
  applyGate();
  checkMembership().then(function () {
    refreshBar(); applyGate();
    var o = loadOrder();
    if (!member && o && o.orderId) {
      checkState(o.orderId, function (paid) {
        if (paid) recordMembership(o).then(function () { member = true; saveOrder(null); refreshBar(); applyGate(); });
      });
    }
  });
})();
