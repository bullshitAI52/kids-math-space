// Actions for 小孩数学空间: a kid-facing library of math knowledge cards
// filed under bright categories. Cards and categories are user-owned data
// in ctx.db; card images live in ctx.blobs (only the key is stored).

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import { privileged } from "@space/privileged";
import * as schema from "./schema";

// ---------- shared shapes ----------

const categoryShape = z.object({
  id: z.number(),
  name: z.string(),
  color: z.string(),
  card_count: z.number(),
});

const practiceItemShape = z.object({
  q: z.string(),
  a: z.string(),
});

const cardShape = z.object({
  id: z.number(),
  title: z.string(),
  points: z.string(),
  category_id: z.number(),
  image_url: z.string().nullable(),
  link_url: z.string().nullable(),
  content_kind: z.enum(["page", "comic"]).nullable(),
  page_count: z.number(),
  practice: z.array(practiceItemShape),
  created_at: z.string(),
});

// Parse the stored comic page-list JSON; anything malformed reads as
// no pages rather than breaking the whole library.
function parsePages(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p): p is string => typeof p === "string");
  } catch {
    return [];
  }
}

function contentKindOf(row: {
  contentHtml: string | null;
  pages: string | null;
}): "page" | "comic" | null {
  if (row.pages) return "comic";
  if (row.contentHtml) return "page";
  return null;
}

// Parse the stored practice JSON; anything malformed reads as no
// practice rather than breaking the whole library.
function parsePractice(raw: string): { q: string; a: string }[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: { q: string; a: string }[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as { q?: unknown }).q === "string" &&
        typeof (item as { a?: unknown }).a === "string"
      ) {
        out.push({
          q: (item as { q: string }).q,
          a: (item as { a: string }).a,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

// The editor's practice input: one question per line, the answer on
// the same line after 「答：」 (a line starting with 「答：」 continues
// the previous question's answer). Lines without 「答：」 are kept as
// questions with an empty answer.
function parsePracticeText(text: string): { q: string; a: string }[] {
  const out: { q: string; a: string }[] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const marker = line.indexOf("答：");
    if (marker === 0) {
      const prev = out[out.length - 1];
      if (prev) {
        const ans = line.slice(2).trim();
        prev.a = prev.a ? `${prev.a} ${ans}` : ans;
      }
      continue;
    }
    if (marker > 0) {
      out.push({
        q: line.slice(0, marker).trim(),
        a: line.slice(marker + 2).trim(),
      });
    } else {
      out.push({ q: line, a: "" });
    }
  }
  return out.filter((item) => item.q.length > 0).slice(0, 20);
}


const libraryResponse = z.object({
  categories: z.array(categoryShape),
  cards: z.array(cardShape),
});

const categoryResponse = z.object({ category: categoryShape });
const cardResponse = z.object({ card: cardShape });
const doneResponse = z.object({ ok: z.literal(true) });
const seedResponse = z.object({
  seeded: z.boolean(),
  seeded_cards: z.number(),
});

const imageInput = z.object({
  dataBase64: z.string().min(1).max(16_000_000),
  mimeType: z.string().min(1).max(100),
});

const IMAGE_MIMES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];

// Palette keys, cycled for categories the user adds later.
const PALETTE = [
  "coral",
  "blue",
  "purple",
  "green",
  "teal",
  "pink",
  "orange",
  "amber",
] as const;

const PRESET_CATEGORIES: ReadonlyArray<{
  name: string;
  color: string;
  sortOrder: number;
}> = [
  { name: "乘法公式", color: "coral", sortOrder: 0 },
  { name: "因式分解", color: "blue", sortOrder: 1 },
  { name: "方程", color: "purple", sortOrder: 2 },
  { name: "数与计算", color: "green", sortOrder: 3 },
  { name: "几何", color: "teal", sortOrder: 4 },
  { name: "应用题", color: "pink", sortOrder: 5 },
];

// The four starter cards the user sent with the build request — titles,
// categories, and 要点 are the user's own words, verbatim.
const SEED_CARDS: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "brackets",
    title: "搞定带符号的括号：两种方法大对决",
    categoryName: "方程",
    points:
      "方法1 魔法分身——把括号前的符号和数字看成不可分割的整体，一起乘进去，异号得负、负负得正，一步到位；方法2 先算内部、再处理符号——括号前是负号时，去括号每一项都要变号，别漏。例：5 − 2(3x − 4) = 21 → 5 − 6x + 8 = 21。",
  },
  {
    slot: "cross",
    title: "因式分解：十字相乘法",
    categoryName: "因式分解",
    points:
      "x² + bx + c 想拆成 (x + m)(x + n)，就找两个数 m、n，让 m + n = b、m × n = c；交叉相乘再相加，正好等于一次项系数就对了。例：x² + 5x + 6 = (x + 2)(x + 3)；2x² − 7x + 3 = (2x − 1)(x − 3)。",
  },
  {
    slot: "diffSquare",
    title: "差的平方：用面积看懂 (a − b)²",
    categoryName: "乘法公式",
    points:
      "(a − b)² = a² − 2ab + b²。用面积想：大正方形 a² 减去两条长条 ab，小角 b² 被减了两次，要加回一次。试一试：(5 − 2)² = 25 − 20 + 4 = 9。",
  },
  {
    slot: "sumSquare",
    title: "和的平方：(a + b)² 的面积图",
    categoryName: "乘法公式",
    points:
      "(a + b)² = a² + 2ab + b²。用面积想：边长 a + b 的大正方形，被分成 a²、两个 ab 长条和 b²，正好拼满。记住中间项是 2ab，别漏。",
  },
];

// The 13 cards added on 2026-11-25 (two batches the user sent the same
// evening, processed once): 4 finished teaching images used as-is, 9
// redrawn clean diagrams. Titles, categories, and 要点 are the user's
// own words, verbatim.
const SEED_CARDS_V3: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "sameSideInterior",
    title: "什么是同旁内角",
    categoryName: "几何",
    points:
      "两条直线被第三条直线（截线）所截，在两条直线的内部、截线同一侧的两个角，叫同旁内角，位置像字母 U。如果两直线平行，同旁内角互补：∠1 + ∠2 = 180°。",
  },
  {
    slot: "parallelogramAngles",
    title: "平行四边形的同旁内角互补",
    categoryName: "几何",
    points:
      "平行四边形里相邻的两个角就是同旁内角（由一组平行线加一条边作截线形成），所以互补：∠A + ∠B = 180°、∠C + ∠D = 180°。知道一个角，就能推出其余三个角。",
  },
  {
    slot: "squareSpeed",
    title: "完全平方公式速算：接近整百、整千的数",
    categoryName: "乘法公式",
    points:
      "看到 102、998 这种接近整百、整千的数，先拆成（整百 ± 小数），再套完全平方公式：102² = (100+2)² = 10000 + 400 + 4 = 10404；998² = (1000−2)² = 1000000 − 4000 + 4 = 996004；顺带记住 101² = 10201、999² = (1000−1)² = 998001。展开三项别漏中间项 2ab。",
  },
  {
    slot: "bracketFirst",
    title: "去括号：−2(x−2) 先变成 −(2x−4)",
    categoryName: "方程",
    points:
      "算 2x − 2(x−2)，先把括号前的 −2 乘进去，变成 2x − (2x−4)；再去括号、逐项变号：= 2x − 2x + 4 = 4。易错点：括号前是负号，去括号时里面每一项都要变号，−4 要变 +4。",
  },
  {
    slot: "congruenceFive",
    title: "全等三角形判定五法",
    categoryName: "几何",
    points:
      "SSS：三边对应相等；SAS：两边及其夹角对应相等；ASA：两角及其夹边对应相等；AAS：两角和其中一角的对边对应相等；HL：只用于直角三角形，斜边和一条直角边对应相等。注意：SSA（两边和其中一边的对角）不能判定全等，别上当。",
  },
  {
    slot: "segmentAdd",
    title: "线段加减：由 AE + CD = AD 推出 AC = AE",
    categoryName: "几何",
    points:
      "两条线段都加上同一段 CD，结果都等于同一条 AD，那么这两条线段就相等：AE + CD = AD、AC + CD = AD，所以 AC = AE。找全等缺的那条边时，先看看图上有没有这种「等量加等量」的关系。例：再配上 DE = BC、AD = AB，就能用 SSS 判定 △EAD ≌ △CAB。",
  },
  {
    slot: "overlapSplit",
    title: "叠在一起的三角形：分开画，对应看",
    categoryName: "几何",
    points:
      "两个三角形叠放或交叉时，先把它们分开各画一个，标出已知相等的边和角，对应关系立刻就清楚了。例：图中 ad = de、∠1 = ∠2，分开看就知道哪条边对哪条边、哪个角对哪个角。",
  },
  {
    slot: "kiteCommon",
    title: "公共边：风筝形里的对角线",
    categoryName: "几何",
    points:
      "风筝形 ABCD 里 AB = AD、CB = CD，对角线 AC 是两个三角形的公共边——公共边不用题目给，它自己就在图里。凑齐三边，△ABC ≌ △ADC（SSS）。做全等题先找隐藏条件：公共边、公共角、对顶角。",
  },
  {
    slot: "correspondenceOrder",
    title: "全等对应关系：看字母顺序，不看位置",
    categoryName: "几何",
    points:
      "△ABC ≌ △EFD，字母按顺序一一对应：A↔E、B↔F、C↔D，所以 AB = EF、BC = FD、AC = ED，∠A = ∠E、∠B = ∠F、∠C = ∠D。易错点：不能看图形位置猜对应，B 和 D 位置像也不是对应点。口诀：全等看顺序，字母来配对；前前对应前，后后对应后。",
  },
  {
    slot: "bracketRule",
    title: "去括号规则：负号入内，每项变号",
    categoryName: "方程",
    points:
      "括号前是减号，去括号后每一项都要变号：−(a + b) = −a − b；−(a − b) = −a + b；5 − (2x + 3) = 5 − 2x − 3；5 − 2(3x − 4) = 5 − 6x + 8。口诀：负号入内，正变负、负变正。",
  },
  {
    slot: "commonAngle",
    title: "想证线段相等：先证两个三角形全等",
    categoryName: "几何",
    points:
      "要证两条线段相等（比如 AD = AE），先看它们分别在哪个三角形里，把这两个三角形证全等，对应边自然相等。例：AB = AC、∠B = ∠C，再加上公共角 ∠A，用 ASA 证 △ACD ≌ △ABE，就得到 AD = AE。常配套的还有 AAS：两个角和其中一角的对边对应相等，也能判定全等。",
  },
  {
    slot: "combineTerms",
    title: "解方程基本功：合并同类项",
    categoryName: "方程",
    points:
      "先把左边的 x 项合并、常数归堆，再移项，最后把系数化为 1。例1：3x − 4x + 8 = 5 → −x = −3 → x = 3。例2：4x − 6x + 2 = 14 → −2x = 12 → x = −6。注意：−x = −3 时两边同除以 −1，得 x = 3，别把符号弄丢。",
  },
  {
    slot: "bracketEquation",
    title: "带括号的方程：完整例题",
    categoryName: "方程",
    points:
      "解题顺序：去括号 → 合并同类项 → 移项 → 系数化为 1。例1：2x − 4(2x − 3) = 18 → 2x − 8x + 12 = 18 → −6x = 6 → x = −1。例2：3x − 4(x − 2) = 5 → 3x − 4x + 8 = 5 → −x = −3 → x = 3。去括号最易错：−4 × (−3) = +12、−4 × (−2) = +8。",
  },
];

// The 6 cards of the third batch (sent later the same evening):
// 3 finished teaching images used as-is, 3 redrawn clean diagrams.
// Titles, categories, and 要点 are the user's own words, verbatim.
const SEED_CARDS_V4: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "parallelogramAltAngles",
    title: "平行四边形内错角相等",
    categoryName: "几何",
    points:
      "平行四边形的对边平行，对角线就是截线：以 AC 为截线，∠1 = ∠2（AB ∥ CD 的内错角）；以 BD 为截线，∠3 = ∠4（AD ∥ BC 的内错角）。内错角在截线的两侧、两条直线的内部，形状像字母 Z。口诀：平行四边两组对，内错角，相等配。",
  },
  {
    slot: "parallelCriterion",
    title: "平行线判定：内错角相等，两直线平行",
    categoryName: "几何",
    points:
      "这张和上一张正好反着用：性质是「平行 → 内错角相等」，判定是「内错角相等 → 平行」。直线 a、b 被截线 c 所截，如果有一组内错角相等，就能判定 a ∥ b。",
  },
  {
    slot: "minusToPlus",
    title: "减正数 = 加负数：数轴魔法",
    categoryName: "数与计算",
    points:
      "减去一个正数，等于加上它的相反数：5 − 2 = 5 + (−2) = 3。数轴上想：减正数是面朝正方向往后退 2 步；加负数是转身往回走 2 步——到的位置一模一样。生活里也一样：花钱 2 元 = 欠债增加 2 元。",
  },
  {
    slot: "diffSquares",
    title: "平方差公式：a² − b² = (a + b)(a − b)",
    categoryName: "乘法公式",
    points:
      "两个数的平方差，等于它们的和乘以它们的差：a² − b² = (a + b)(a − b)。面积上看：大正方形挖掉小正方形，剩下的图形正好拼成那个长方形。速算例：102² − 98² = (102 + 98) × (102 − 98) = 200 × 4 = 800。",
  },
  {
    slot: "inequalityRight",
    title: "解一元一次不等式：把 x 挪到右边",
    categoryName: "方程",
    points:
      "解不等式的步骤和解方程一样：移项、合并、系数化为 1。小窍门：x 的系数是负数时，把 x 项移到右边、让系数保持正数，就不用操心变号。例：10 − 4x < 2 → 10 − 2 < 4x → x > 2；15 − 3x > 3 → 15 − 3 > 3x → x < 4；12 + 4x < 28 → x < 4。最后提醒：如果真的两边除以负数，不等号必须反过来。",
  },
  {
    slot: "cowGrass",
    title: "牛吃草问题：草在长，牛在吃",
    categoryName: "应用题",
    points:
      "模型：原有草量 + 生长速度 × 周数 = 牛头数 × 周数（每头牛每周吃 1 份）。例：草可供 27 头牛吃 6 周，或 23 头牛吃 9 周。设原有草量 x、每周长草 y：x + 6y = 27 × 6，x + 9y = 23 × 9，解得 x = 72、y = 15。问 21 头牛吃几周：72 + 15t = 21 × t，解得 t = 12 周。关键：草不是死的，它一边被吃、一边在长。",
  },
];

// The 5 cards of the fourth batch (sent 2026-11-25): 2 finished teaching
// images used as-is, 3 redrawn clean diagrams. Titles, categories, and
// 要点 are the user's own words, verbatim.
const SEED_CARDS_V5: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "moneySave",
    title: "存钱大作战：列不等式",
    categoryName: "应用题",
    points:
      "小明原有 10 元，每天存 5 元，存 x 天后钱要超过 25 元：原有 10 元 + 每天存 5 元 × 天数 > 25 元，列成不等式 10 + 5x > 25。解：5x > 15，x > 3，所以至少存 4 天，钱才超过 25 元。列不等式和列方程一样，先找「超过、至少、不足」这类关键词来定不等号的方向。",
  },
  {
    slot: "commonFactor",
    title: "提公因式法：先找公因式",
    categoryName: "因式分解",
    points:
      "5y² − 10y 两项里都有 5y，把它提出来：5y² − 10y = 5y(y − 2)，选 A。提公因式三步：① 找各项系数的最大公约数；② 找各项都有的相同字母；③ 字母取最低次幂。验算：5y(y − 2) 展开正好等于 5y² − 10y。",
  },
  {
    slot: "signRules",
    title: "符号乘法口诀：同号得正，异号得负",
    categoryName: "方程",
    points:
      "乘法符号口诀：同号得正（+·+ = +，−·− = +），异号得负（+·− = −，−·+ = −）。去括号就是在做符号乘法：5 − 2(3x − 4) = 21，先算 (−2)·(3x) = −6x（异号得负）、(−2)·(−4) = +8（负负得正），得 5 − 6x + 8 = 21。强化练习：x − 3(2x − 4) = 7 → x − 6x + 12 = 7 → x = 1。",
  },
  {
    slot: "splitEquation",
    title: "一类方程：ax + b(c − x) = d",
    categoryName: "方程",
    points:
      "这种方程先去括号：把 (c − x) × b 展开成 bc − bx，再合并同类项。例1：2x + (4 − x) × 4 = 10 → 2x + 16 − 4x = 10 → −2x = −6 → x = 3。例2：2x + (3 − x) × 5 = 9 → 2x + 15 − 5x = 9 → −3x = −6 → x = 2。应用题里把总数拆成两部分时（比如鸡兔同笼），经常列出这种式子。",
  },
  {
    slot: "inequalityMove",
    title: "不等式移项，符号不变",
    categoryName: "方程",
    points:
      "解不等式移项的时候，不等号的方向不用变，照着解方程做就行。例1：10 + 5x > 25 → 5x > 25 − 10 → 5x > 15 → x > 3，全程都是 >。例2：15 − 3x > 3 → 15 − 3 > 3x → 4 > x，也就是 x < 4。只有一种情况要变号：两边同时乘以或除以负数时，不等号才反过来。",
  },
];

// The 3 math cards of the fifth batch (sent 2026-11-25; the same send
// also carried 7 programming images, deliberately not carded pending
// the user's decision). All three diagrams are redrawn clean; the
// chicken-rabbit card uses the 假设法 from the brief, not the source
// draft's matrix method (whose final answer didn't check out). Titles,
// categories, and 要点 are the user's own words, verbatim.
const SEED_CARDS_V6: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "arithmeticSeq",
    title: "等差数列：通项公式与求和",
    categoryName: "数与计算",
    points:
      "相邻两项的差固定（这个差叫公差 d）的数列，叫等差数列。第 n 项 = 第一项 + (n − 1) × 公差。例：2, 4, 6, 8, 10… 公差是 2，第 n 项 = 2 + (n − 1) × 2 = 2n，所以第 100 项是 200。求和公式：S = 项数 ×（第一项 + 最后一项）÷ 2。前 5 项和 = 5 × (2 + 10) ÷ 2 = 30；前 100 项和 = 100 × (2 + 200) ÷ 2 = 10100。",
  },
  {
    slot: "treePlanting",
    title: "植树问题：间隔数 = 棵数 − 1",
    categoryName: "应用题",
    points:
      "两端都栽树时，间隔数比棵数少 1：3 棵树只有 2 个间隔。例：第一棵种在 1 米处、每隔 2 米种一棵，第 x 棵的位置 = 1 + (x − 1) × 2 = 2x − 1（米）：第 2 棵在 3 米，第 3 棵在 5 米。这也是等差数列通项公式里为什么是 (n − 1) 的来历：从第一项出发，只走了 n − 1 个间隔。",
  },
  {
    slot: "chickenRabbit",
    title: "鸡兔同笼：假设法",
    categoryName: "应用题",
    points:
      "鸡兔同笼共 48 只、100 只脚。假设全是鸡：脚只有 48 × 2 = 96 只，还少 100 − 96 = 4 只脚；每把一只鸡换成一只兔，脚就多 2 只，所以兔 = 4 ÷ 2 = 2 只，鸡 = 48 − 2 = 46 只。验算：46 × 2 + 2 × 4 = 92 + 8 = 100 ✓。口诀：假设全是鸡，差的脚数除以 2，就是兔的只数。",
  },
];

// The 11 cards of the v7 batch (2026-11-25): the 6 programming cards
// left over from the fifth send — the user decided to file them in this
// space under a new 编程 category — plus the 4 cards of the sixth send
// and 1 card from the seventh send. 5 finished images used as-is, 6
// redrawn clean diagrams. Titles, categories, and 要点 are the user's
// own words, verbatim.
const SEED_CARDS_V7: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "encapsulation",
    title: "封装：把秘密藏进盒子里",
    categoryName: "编程",
    points:
      "封装就是把内部细节藏起来，只留出对外用的开关。内部（Private）：电池、马达、线路，外面看不见也摸不着；外部（Public）：遥控器和开关，谁都能用。用的人不用知道里面怎么工作，会按遥控器就行。",
  },
  {
    slot: "classObject",
    title: "类与对象：模板和实例",
    categoryName: "编程",
    points:
      "类（Class）是模板，对象（Object）是按模板做出来的具体实例。属性 = 有什么（名字、年龄、颜色、品种）；方法 = 能做什么（叫、跑、吃、睡）。哈士奇、土狗、柴犬、拉布拉多都抽象成 Dog 类，再按模板创建出具体的对象，比如 2 岁的「刀盾狗」。",
  },
  {
    slot: "abstractionFruit",
    title: "抽象与类：模板是怎么来的",
    categoryName: "编程",
    points:
      "抽象，就是把一类东西的共同点提炼出来：苹果、香蕉、梨各不相同，共同点是「都能吃」，就抽象成「水果」这一类。类就是抽象出来的模板，里面定两样东西：属性（有什么）和方法（能做什么）；填不同的参数进去，就能造出不同的对象。和函数一样，都是把规律先提炼成一个模板，再反复使用。",
  },
  {
    slot: "oopThree",
    title: "面向对象三要素：封装、继承、多态",
    categoryName: "编程",
    points:
      "封装：把类内部的细节藏起来，只留接口给外面用。继承：子类自动拥有父类的属性和方法，还能加自己的新本领——比如学生、员工都继承「人类」，人类会的东西他们都会。多态：同一个方法，不同的对象做起来样子不同——小狗「叫」是汪汪，小猫「叫」是喵喵。",
  },
  {
    slot: "classMold",
    title: "类是模具，对象是产品",
    categoryName: "编程",
    points:
      "类就像一张图纸、一个模具，定义了属性（特征）和方法（行为）。按图纸造出来的实物叫对象（实例）：class Cat 造出 cat1 汤姆（黑色）和 cat2 泡面（白色）。__init__ 是初始化方法，创建对象时自动运行，负责给属性赋上初值。一个模具，可以生产出许多不同的产品。",
  },
  {
    slot: "pythonSymbols",
    title: "Python 符号通关：点号、括号、冒号",
    categoryName: "编程",
    points:
      "class 是定义类的关键字，后面的冒号 : 表示「代码块从这里开始」；def __init__(self, …) 是初始化方法，self 指将来造出来的那一个对象；self.name = name 是把传进来的值装进属性，等号 = 是赋值；cat1.meow() 里的点号 . 是「访问它里面的东西」，小括号 () 是「启动这个动作」，千万不能忘；引号 \" \" 里是文字内容；# 后面是注释，写给人看的。",
  },
  {
    slot: "seqTrees",
    title: "等差数列像种树：为什么是 (n − 1)",
    categoryName: "数与计算",
    points:
      "等差数列就像一排等距离种下的树：走到第 n 棵树，只需要跨过 (n − 1) 个间隔；每个间隔就是公差 d。所以第 n 项 = 起点 a₁ + (n − 1) × d。记住这个画面，通项公式就不会记错。",
  },
  {
    slot: "elimination",
    title: "二元一次方程组：加减消元法",
    categoryName: "方程",
    points:
      "两个方程里，把同一个未知数的系数配成相同，两式相减就能消掉它。例：6x + 9y = 930 和 9x + 6y = 1020：x 的系数 6 和 9 的最小公倍数是 18，第一式 ×3、第二式 ×2，两式相减得 15y = 750，y = 50；代回去得 x = 80。验算：6 × 80 + 9 × 50 = 930 ✓。关键：先用最小公倍数把系数配齐，才能消元。",
  },
  {
    slot: "cowGrassParts",
    title: "牛吃草：设份数列方程组",
    categoryName: "应用题",
    points:
      "把每头牛每天吃的草量定为 1 份，设初始草量 x 份、每天新长 y 份。例：20 头牛 10 天吃完、15 头牛 20 天吃完：x + 10y = 20 × 10 = 200，x + 20y = 15 × 20 = 300，两式相减得 y = 10，再得 x = 100。彩蛋：每天新长的草正好够 10 头牛吃，所以最多养 10 头牛，草永远吃不完。",
  },
  {
    slot: "cowGrassForever",
    title: "牛吃草：什么时候草吃不完",
    categoryName: "应用题",
    points:
      "原有草量 75 份、每天长 15 份、z 头牛吃 t 天：75 + 15t = z × t，整理得 t = 75 ÷ (z − 15)。当 z ≤ 15，也就是牛每天吃掉的草不超过草每天新长的量，草永远吃不完；z 越大，吃完得越快。这个公式像花老本：能撑的天数 = 老本 ÷（每天开销 − 每天收入）。",
  },
  {
    slot: "plusOmit",
    title: "正数前面的\"+\"号可以省略",
    categoryName: "数与计算",
    points:
      "正数前面的 + 号一般可以省略，直接写数字就代表正数：+2 写成 2，+120 写成 120。注意：算式中间的 + 是加号，不能省：+10 + (+5) 简化成 10 + 5。把开头的 + 号省掉，算式更清晰，也不容易和加号混淆。",
  },
];

// The 7 cards of the v8 batch (2026-11-25): rational numbers (4) and
// inequalities (3), all with redrawn clean diagrams. The same seed run
// also swaps the images of 2 existing cards whose pictures are
// handwritten photos (see IMAGE_SWAPS_V8). Titles, categories, and
// 要点 are the user's own words, verbatim.
const SEED_CARDS_V8: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "rationalTree",
    title: "有理数全家福：分类图",
    categoryName: "数与计算",
    points:
      "有理数包括整数和分数。按符号分三大类：正有理数、0、负有理数；记住 0 既不是正数，也不是负有理数。整数里有正整数、0、负整数；分数里有正分数、负分数。有限小数和无限循环小数都能化成分数，所以它们也是有理数。",
  },
  {
    slot: "oppositeAbs",
    title: "相反数与绝对值",
    categoryName: "数与计算",
    points:
      "只有符号不同的两个数互为相反数：5 的相反数是 −5，0 的相反数还是 0。一个数在数轴上到原点的距离，叫它的绝对值：|−5| = 5，|5| = 5，|0| = 0，绝对值永远不会是负数。求法：正数取它本身，负数取它的相反数，0 还是 0。",
  },
  {
    slot: "rationalAddSub",
    title: "有理数加减法：同号异号分开算",
    categoryName: "数与计算",
    points:
      "加法：同号两数相加，取相同的符号，绝对值相加，如 (−3) + (−5) = −8；异号两数相加，取绝对值较大的符号，绝对值相减，如 (−7) + 4 = −3。减法：减去一个数，等于加上它的相反数，如 5 − (−2) = 5 + 2 = 7，−3 − 5 = −3 + (−5) = −8。所以减法最后都变成加法来算。",
  },
  {
    slot: "rationalMulDiv",
    title: "有理数乘除法：先定符号再算数",
    categoryName: "数与计算",
    points:
      "乘除法先定符号再算数：同号得正，异号得负，然后把绝对值相乘除。如 (−3) × (−4) = 12，(−3) × 5 = −15，(−12) ÷ (−3) = 4。除法还有一招：除以一个数，等于乘它的倒数，如 (−6) ÷ 2 = (−6) × 1/2 = −3。注意：0 不能作除数，0 没有倒数。",
  },
  {
    slot: "ineqProperties",
    title: "不等式三条基本性质",
    categoryName: "方程",
    points:
      "性质1：不等式两边加（或减）同一个数，不等号方向不变。性质2：两边乘（或除以）同一个正数，方向不变。性质3（最容易错）：两边乘（或除以）同一个负数，方向必须改变！例：由 −2x > 6，两边除以 −2，要变号，得 x < −3。",
  },
  {
    slot: "ineqSteps",
    title: "一元一次不等式：解法五步加数轴解集",
    categoryName: "方程",
    points:
      "解法和解方程一样五步：去分母、去括号、移项、合并同类项、系数化为 1；只有系数化 1 时除以负数才要变号。解集要画在数轴上：> 和 < 用空心圈，≥ 和 ≤ 用实心点；大于往右画，小于往左画。例：2x + 3 > 7，解得 x > 2，数轴上在 2 处画空心圈、向右画线。",
  },
  {
    slot: "ineqSystem",
    title: "不等式组：解集口诀",
    categoryName: "方程",
    points:
      "先把组里每个不等式分别解出来，再在数轴上找它们的公共部分。口诀：同大取大（x > 2 且 x > 5，取 x > 5）；同小取小（x < 2 且 x < 5，取 x < 2）；大小小大中间找（x > 2 且 x < 5，取 2 < x < 5）；大大小小无处找（x > 5 且 x < 2，无解）。",
  },
];

// Existing cards whose seed image is a handwritten photo; the v8 seed
// replaces just the picture with a clean redrawn diagram. A swap only
// happens while the card still carries its untouched v7 seed image
// (matched by the deterministic blob key) — a card the user edited,
// re-imaged, renamed, or deleted is never touched.
const IMAGE_SWAPS_V8: ReadonlyArray<{
  title: string;
  slot: string;
  fromKey: string;
  toKey: string;
}> = [
  {
    title: "牛吃草：什么时候草吃不完",
    slot: "cowGrassForeverNew",
    fromKey: "cards/seed-v7-cowGrassForever",
    toKey: "cards/seed-v8-cowGrassForever",
  },
  {
    title: "类是模具，对象是产品",
    slot: "classMoldNew",
    fromKey: "cards/seed-v7-classMold",
    toKey: "cards/seed-v8-classMold",
  },
];

// The 15 cards of the v9 batch (2026-11-25): Pythagoras x3,
// inequalities x4, coordinate plane x4, roots x4 — all with redrawn
// clean diagrams. Titles, categories, and 要点 are the user's own
// words, verbatim.
const SEED_CARDS_V9: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "pythagoras",
    title: "勾股定理：a² + b² = c²",
    categoryName: "几何",
    points:
      "在直角三角形里，两条直角边的平方和，等于斜边的平方：a² + b² = c²（c 是斜边）。面积上看：长在两条直角边上的正方形，加起来正好等于长在斜边上的正方形。例：直角边 3 和 4，斜边就是 5，因为 3² + 4² = 9 + 16 = 25 = 5²。已知两边求第三边：求斜边 c = √(a² + b²)；求直角边 a = √(c² − b²)。",
  },
  {
    slot: "pythagorasConverse",
    title: "勾股逆定理：判断是不是直角三角形",
    categoryName: "几何",
    points:
      "反过来用：如果一个三角形的三条边满足 a² + b² = c²（c 是最长边），那它就是直角三角形。例：5、12、13：5² + 12² = 25 + 144 = 169 = 13² ✓，是直角三角形。常用勾股数背下来：3、4、5；6、8、10；5、12、13；8、15、17。判断时先找最长边当 c，再算两小边的平方和对不对得上。",
  },
  {
    slot: "ladderWall",
    title: "勾股定理应用：梯子靠墙",
    categoryName: "应用题",
    points:
      "梯子、墙和地面正好围成一个直角三角形。例：一架梯子长 5 米，斜靠在墙上，梯子脚离墙 3 米，问梯子顶到地面多高？高 = √(5² − 3²) = √(25 − 9) = √16 = 4 米。生活里求高度、求距离、求对角线，常常就是先找出那个藏起来的直角三角形，再用 a² + b² = c²。",
  },
  {
    slot: "ineqSymbols",
    title: "认识不等号：五种符号",
    categoryName: "方程",
    points:
      "表示大小关系的符号有五个：> 大于、< 小于、≥ 大于或等于（不小于）、≤ 小于或等于（不大于）、≠ 不等于。开口朝着大的数，尖角朝着小的数。≥ 和 ≤ 都带一个等号，意思是「可以相等」：x ≥ 3 表示 x 可以是 3，也可以比 3 大。",
  },
  {
    slot: "ineqKeywords",
    title: "列不等式：关键词定方向",
    categoryName: "应用题",
    points:
      "列不等式先找关键词定方向：超过、多于 → >；低于、少于 → <；不超过、至多、最多 → ≤；不低于、至少、最少 → ≥。例：限速 60 就是速度 ≤ 60；身高至少 1.2 米才能坐过山车，就是身高 ≥ 1.2；买 3 支笔不超过 20 元，就是 3x ≤ 20。看到「至少、不低于」别写成 >，要带等号。",
  },
  {
    slot: "ineqInteger",
    title: "不等式的整数解：正整数解和最大整数解",
    categoryName: "方程",
    points:
      "不等式的解有很多个，常考的是整数解。例1：x < 5 的正整数解是 1、2、3、4（0 不是正整数，5 取不到）。例2：2x − 1 ≤ 7，解得 x ≤ 4，它的最大整数解是 4，非负整数解是 0、1、2、3、4。做法：先解出范围，再在数轴上数整数点，注意端点取得到取不到。",
  },
  {
    slot: "ineqSystemExample",
    title: "不等式组例题：数轴上找公共部分",
    categoryName: "方程",
    points:
      "例：解不等式组 x + 1 > 3 和 2x ≤ 8。先分别解：第一个得 x > 2，第二个得 x ≤ 4。把两个解集画在同一条数轴上，重叠的那段就是答案：2 < x ≤ 4。注意端点：2 是空心圈（取不到），4 是实心点（取得到）。两个解集没有重叠部分时，不等式组无解。",
  },
  {
    slot: "coordSystem",
    title: "平面直角坐标系：横轴、纵轴和原点",
    categoryName: "几何",
    points:
      "两条互相垂直的数轴组成平面直角坐标系：水平的叫 x 轴（横轴），竖直的叫 y 轴（纵轴），交点叫原点 O，坐标 (0, 0)。平面被两轴分成四个象限。点 P 的坐标记作 (x, y)：先横后纵，中间逗号隔开，外面括号括好。例：P(3, 2) 表示从原点向右走 3、再向上走 2 到达的位置。",
  },
  {
    slot: "coordQuadrants",
    title: "四个象限的符号规律",
    categoryName: "几何",
    points:
      "从右上开始逆时针数：第一象限 (+, +)、第二象限 (−, +)、第三象限 (−, −)、第四象限 (+, −)。口诀：一正正、二负正、三负负、四正负。注意：坐标轴上的点不属于任何象限——x 轴上的点纵坐标是 0，如 (3, 0)；y 轴上的点横坐标是 0，如 (0, −2)。",
  },
  {
    slot: "coordDistance",
    title: "点到两轴的距离：取绝对值",
    categoryName: "几何",
    points:
      "点 P(x, y) 到 x 轴的距离 = |y|，到 y 轴的距离 = |x|。距离是长度，永远不取负数，所以要加绝对值。例：P(−3, 4) 到 x 轴的距离是 4，到 y 轴的距离是 3。易错点：到 x 轴看纵坐标，到 y 轴看横坐标，别看反了。",
  },
  {
    slot: "coordSymmetry",
    title: "对称点坐标：谁对称谁变号",
    categoryName: "几何",
    points:
      "点 (x, y) 关于 x 轴对称，横坐标不变、纵坐标变号 → (x, −y)；关于 y 轴对称，纵坐标不变、横坐标变号 → (−x, y)；关于原点对称，两个坐标都变号 → (−x, −y)。例：(2, 3) 关于 x 轴的对称点是 (2, −3)，关于 y 轴是 (−2, 3)，关于原点是 (−2, −3)。口诀：关于谁对称，谁就不变，另一个变号；关于原点，两个都变。",
  },
  {
    slot: "sqrtBasic",
    title: "平方根与算术平方根",
    categoryName: "数与计算",
    points:
      "如果 x² = a，那么 x 就叫做 a 的平方根。正数有两个平方根，互为相反数：25 的平方根是 5 和 −5，记作 ±5；0 的平方根只有 0；负数没有平方根。其中正的那个平方根叫算术平方根：25 的算术平方根是 5，记作 √25 = 5。√ 叫根号，根号下面的数（被开方数）不能是负数。",
  },
  {
    slot: "sqrtTable",
    title: "开平方：先背平方数表",
    categoryName: "数与计算",
    points:
      "开平方是平方的逆运算，先把常见平方数背熟：1²=1，2²=4，3²=9，4²=16，5²=25，6²=36，7²=49，8²=64，9²=81，10²=100，11²=121，12²=144，13²=169，14²=196，15²=225。看到 √144 就反着查表，得 12。不是完全平方数也能估：√50 在 7 和 8 之间（49 < 50 < 64），大约是 7.1。",
  },
  {
    slot: "sqrtSimplify",
    title: "二次根式化简与加减乘除",
    categoryName: "数与计算",
    points:
      "化简：√(a×b) = √a × √b（a、b 都不小于 0），如 √12 = √(4×3) = 2√3。加减：化成最简后，根号里相同的才能合并，如 √18 + √8 = 3√2 + 2√2 = 5√2。乘法：√3 × √6 = √18 = 3√2。分母有根号要化掉（分母有理化）：1/√2 = √2/2（分子分母同乘 √2）。",
  },
  {
    slot: "cbrtCompare",
    title: "立方根：负数也有份",
    categoryName: "数与计算",
    points:
      "如果 x³ = a，那么 x 叫做 a 的立方根，记作 ³√a。每个数都有一个立方根：正数的立方根是正数，负数的立方根是负数，0 的立方根是 0。例：³√27 = 3，³√(−8) = −2。和平方根的两个区别：① 负数没有平方根，但有立方根；② 立方根只有一个，不用写 ±。",
  },
];

const SEED_CARDS_V10: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "vectorBasic",
    title: "什么是向量：有大小又有方向",
    categoryName: "几何",
    points:
      "向量是既有大小、又有方向的量，用带箭头的线段表示，记作 AB→ 或 a→。向量的大小叫模，记作 |a→|，就是线段的长度。只有大小、没有方向的量叫数量（也叫标量），比如长度、质量。两个特别的向量：零向量的模是 0，方向任意；单位向量的模是 1。大小相等、方向相同的向量叫相等向量。",
  },
  {
    slot: "vectorAddSub",
    title: "向量的加法和减法：首尾相连",
    categoryName: "几何",
    points:
      "加法三角形法则：把第二个向量的起点搬到第一个向量的终点（首尾相连），和向量从第一个的起点指向第二个的终点。平行四边形法则：两个向量同起点时，和向量是它们围成的平行四边形的对角线。减法：a→ − b→ 等于加上 −b→；两个向量同起点时，差向量从减向量的终点指向被减向量的终点。坐标算法：a→ = (x₁, y₁)，b→ = (x₂, y₂)，则 a→ + b→ = (x₁ + x₂, y₁ + y₂)，减法同理。",
  },
  {
    slot: "vectorCoord",
    title: "向量的坐标、模和数乘",
    categoryName: "几何",
    points:
      "向量可以用坐标表示：a→ = (x, y)。模长用勾股定理算：|a→| = √(x² + y²)，例：a→ = (3, 4) 的模是 √(9 + 16) = 5。数乘：λa→ = (λx, λy)：λ > 0 时方向相同，λ < 0 时方向相反，λ = 0 时变成零向量；模变成原来的 |λ| 倍。",
  },
  {
    slot: "vectorDot",
    title: "向量的数量积：算夹角、判垂直",
    categoryName: "几何",
    points:
      "数量积 a→ · b→ = |a→| × |b→| × cosθ（θ 是两向量的夹角），算出来是一个数，不是向量。用坐标算更方便：a→ · b→ = x₁x₂ + y₁y₂。判垂直最好用：a→ ⊥ b→ 当且仅当 a→ · b→ = 0。例：(1, 2) · (2, −1) = 2 − 2 = 0，所以这两个向量互相垂直。",
  },
];

// The 4 cards of the v11 batch (2026-11-25): a new category 「整式运算」
// the user asked for, laying the groundwork for 乘法公式/因式分解.
// Titles, categories, and 要点 are the user's own words, verbatim; each
// card's 3 practice questions live in PRACTICE_E below.
const SEED_CARDS_V11: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "powerSameBase",
    title: "同底数幂相乘：底数不变，指数相加",
    categoryName: "整式运算",
    points:
      "a^m × a^n = a^(m+n)。只有底数相同才能用这个公式。本质是把乘法展开数一数：一共几个 a 连乘，指数就是几。",
  },
  {
    slot: "powerOfPower",
    title: "幂的乘方与积的乘方",
    categoryName: "整式运算",
    points:
      "幂的乘方 (a^m)^n = a^(mn)，指数相乘；积的乘方 (ab)^n = a^n·b^n，括号里每个因数都要乘方。和同底数幂相乘分清：同底数幂相乘是加指数，乘方是乘指数。",
  },
  {
    slot: "monoTimes",
    title: "单项式乘除：系数和字母分开算",
    categoryName: "整式运算",
    points:
      "单项式相乘：系数乘系数，同底数字母指数相加；单项式相除：系数除系数，同底数字母指数相减。带数字的部分叫系数，先算符号再算数。",
  },
  {
    slot: "polyTimesPoly",
    title: "多项式乘多项式：一项一项乘，不重不漏",
    categoryName: "整式运算",
    points:
      "(a+b)(c+d) = ac + ad + bc + bd。前一个括号里的每一项，都要乘后一个括号里的每一项，一共 4 项，乘完再合并同类项。用箭头或格子表可以防漏项。",
  },
];

// The 9 link cards added on 2026-11-25 (v12 batch): external learning
// pages / a repo the user keeps on their own site and GitHub, filed
// into the wall as link cards. Titles and URLs are the user's own,
// verbatim; each 要点 is one sentence saying what the page is. Link
// cards carry no image and no practice.
const SEED_CARDS_V12: ReadonlyArray<{
  title: string;
  categoryName: string;
  points: string;
  linkUrl: string;
}> = [
  {
    title: "面向对象进阶：魔法学院之旅",
    categoryName: "编程",
    points: "跟着魔法学院的故事情节，继续深入学面向对象编程的进阶内容。",
    linkUrl: "http://www.shuanghai.shop/wxh/oop_advanced.html",
  },
  {
    title: "面向对象编程·小学四年级教程",
    categoryName: "编程",
    points: "专门写给小学四年级的面向对象编程入门教程，从零开始认识类和对象。",
    linkUrl: "http://www.shuanghai.shop/xgy/oop_tutorial.html",
  },
  {
    title: "基本不等式解法精讲",
    categoryName: "数与计算",
    points: "基本不等式的解法精讲：怎么用、什么时候用，一步一步讲清楚。",
    linkUrl: "http://www.shuanghai.shop/xby/",
  },
  {
    title: "基本不等式终极指南",
    categoryName: "数与计算",
    points: "基本不等式的终极指南，把公式、变形和常见题型一次整理齐。",
    linkUrl: "http://www.shuanghai.shop/ztx/",
  },
  {
    title: "面积公式推导",
    categoryName: "几何",
    points: "面积公式不是背出来的——看看每个公式是怎么一步步推出来的。",
    linkUrl: "http://www.shuanghai.shop/zkx/",
  },
  {
    title: "玩转因式分解",
    categoryName: "因式分解",
    points: "因式分解的各种玩法集中讲，点开跟着练。",
    linkUrl: "http://www.shuanghai.shop/zwm/",
  },
  {
    title: "理解 x²+y²=9 是圆形",
    categoryName: "几何",
    points: "为什么 x² + y² = 9 画出来是一个圆？点开看它怎么从方程变成图形。",
    linkUrl: "http://www.shuanghai.shop/zxm/",
  },
  {
    title: "正负数大冒险",
    categoryName: "数与计算",
    points: "闯关小游戏，练正负数运算。",
    linkUrl: "http://www.shuanghai.shop/正负数大冒险.html",
  },
  {
    title: "漫画数学",
    categoryName: "数学漫画",
    points: "用漫画讲数学的 GitHub 仓库，点开看漫画版的数学故事。",
    linkUrl: "https://github.com/bullshitAI52/mathmanhua123",
  },
];

// The v13 batch (2026-11-25, replacing v12): the same 9 items, but
// integrated INTO the space instead of linking out, per the user's
// follow-up. The 8 tutorials' full HTML was fetched from the user's
// own server (public IP — the domain does not resolve to it right
// now; same content) and is stored on each card; the comic card
// stores only the page-filename manifest of the mathmanhua123 repo
// (589 PNGs, fetched once via the GitHub API at build time) and the
// reader loads pages from the repo's raw URLs. Titles/categories are
// the user's own; linkUrl is kept only so the seed can find and
// replace any v12 link card with the same title.
const SEED_CARDS_V13: ReadonlyArray<{
  slot: string | null;
  title: string;
  categoryName: string;
  points: string;
  linkUrl: string;
}> = [
  {
    slot: "oopAdvanced",
    title: "面向对象进阶：魔法学院之旅",
    categoryName: "编程",
    points: "跟着魔法学院的故事情节，继续深入学面向对象编程的进阶内容。",
    linkUrl: "http://www.shuanghai.shop/wxh/oop_advanced.html",
  },
  {
    slot: "oopTutorial",
    title: "面向对象编程·小学四年级教程",
    categoryName: "编程",
    points: "专门写给小学四年级的面向对象编程入门教程，从零开始认识类和对象。",
    linkUrl: "http://www.shuanghai.shop/xgy/oop_tutorial.html",
  },
  {
    slot: "ineqSolutions",
    title: "基本不等式解法精讲",
    categoryName: "数与计算",
    points: "基本不等式的解法精讲：怎么用、什么时候用，一步一步讲清楚。",
    linkUrl: "http://www.shuanghai.shop/xby/",
  },
  {
    slot: "ineqGuide",
    title: "基本不等式终极指南",
    categoryName: "数与计算",
    points: "基本不等式的终极指南，把公式、变形和常见题型一次整理齐。",
    linkUrl: "http://www.shuanghai.shop/ztx/",
  },
  {
    slot: "areaFormulas",
    title: "面积公式推导",
    categoryName: "几何",
    points: "面积公式不是背出来的——看看每个公式是怎么一步步推出来的。",
    linkUrl: "http://www.shuanghai.shop/zkx/",
  },
  {
    slot: "factorization",
    title: "玩转因式分解",
    categoryName: "因式分解",
    points: "因式分解的各种玩法集中讲，点开跟着练。",
    linkUrl: "http://www.shuanghai.shop/zwm/",
  },
  {
    slot: "circleEquation",
    title: "理解 x²+y²=9 是圆形",
    categoryName: "几何",
    points: "为什么 x² + y² = 9 画出来是一个圆？点开看它怎么从方程变成图形。",
    linkUrl: "http://www.shuanghai.shop/zxm/",
  },
  {
    slot: "signedNumbers",
    title: "正负数大冒险",
    categoryName: "数与计算",
    points: "闯关小游戏，练正负数运算。",
    linkUrl: "http://www.shuanghai.shop/正负数大冒险.html",
  },
  {
    slot: null,
    title: "漫画数学",
    categoryName: "数学漫画",
    points:
      "《漫画数学王》全三册扫描图，一共 589 页，在空间里直接翻页看。",
    linkUrl: "https://github.com/bullshitAI52/mathmanhua123",
  },
];

// The v14 batch (2026-11-29): 二次函数 filed into this space under a
// new 「函数」 category, per the user's request. Six knowledge cards
// distilled from the 二次函数入门 page the user already built and
// approved (its own wording and worked example y = x² − 2x − 3), each
// with a redrawn clean diagram and 3 practice questions in
// PRACTICE_F below; plus one 专题 card that stores a copy of that
// page's HTML so the interactive lab opens inside this space. The
// original page (static space + GitHub Pages) is not touched.
const SEED_CARDS_V14: ReadonlyArray<{
  slot: string;
  title: string;
  categoryName: string;
  points: string;
}> = [
  {
    slot: "quadBasic",
    title: "二次函数是什么：抛物线长什么样",
    categoryName: "函数",
    points:
      "形如 y = ax² + bx + c（a ≠ 0）的函数叫二次函数，它的图像是一条抛物线。a 是 x² 前面的数（二次项系数），b 是 x 前面的数（一次项系数），c 是单独的数（常数项），也是图像与 y 轴交点的高度。例：y = x² − 2x − 3 里 a = 1、b = −2、c = −3。a = 0 时 x² 项消失，就变成一条直线，不再是二次函数。",
  },
  {
    slot: "quadAxis",
    title: "对称轴公式：x = −b/(2a)",
    categoryName: "函数",
    points:
      "抛物线左右对称，中间那条竖直的折痕线叫对称轴，公式是 x = −b/(2a)，口诀「负 b 除以 2a」。例：y = x² − 2x − 3，x = −(−2) ÷ (2×1) = 1，对称轴是直线 x = 1。注意：c 不参与算对称轴；轴两边等距离的点，y 一样高，比如 (0, −3) 和 (2, −3)。",
  },
  {
    slot: "quadVertex",
    title: "顶点与顶点式：直接读顶点",
    categoryName: "函数",
    points:
      "抛物线的最高点或最低点叫顶点。写成顶点式 y = a(x − h)² + k，顶点就是 (h, k)，对称轴是 x = h，一眼就能读出来。例：y = (x − 1)² − 4 的顶点是 (1, −4)。顶点式就是把 y = ax² 先左右移 h、再上下移 k 搬了个家。防错：h 变号读——(x + 2)² 是 (x − (−2))²，h = −2；k 原样读，符号照抄。",
  },
  {
    slot: "quadOpen",
    title: "开口方向和宽窄：全看 a",
    categoryName: "函数",
    points:
      "a > 0 开口向上（像笑脸 ∪），顶点是最低点，函数有最小值；a < 0 开口向下（像撇嘴 ∩），顶点是最高点，函数有最大值。|a| 越大开口越窄，|a| 越小开口越宽。a 的符号和大小只管形状，不管位置——位置由 h、k（也就是 b、c）决定。",
  },
  {
    slot: "quadDelta",
    title: "判别式 Δ：和 x 轴碰几次",
    categoryName: "函数",
    points:
      "Δ = b² − 4ac 决定抛物线和 x 轴的交点个数：Δ > 0 碰 2 次（两个交点）；Δ = 0 碰 1 次（顶点正好落在 x 轴上）；Δ < 0 不碰（没有交点）。例：y = x² − 2x − 3，Δ = (−2)² − 4×1×(−3) = 16 > 0，所以碰 2 次，交点是 (−1, 0) 和 (3, 0)。",
  },
  {
    slot: "quadComplete",
    title: "配方法：一般式变顶点式",
    categoryName: "函数",
    points:
      "把一般式 y = ax² + bx + c 变成顶点式，靠配方法：① 把 x² 和 x 项先拎出来（a 不是 1 时先提出 a）；② 括号里加上「一次项系数一半的平方」，同时减去它，式子不变；③ 括号里凑成 (x − h)²；④ 合并常数得到 k。例：x² − 2x − 3 = (x² − 2x + 1) − 1 − 3 = (x − 1)² − 4，顶点 (1, −4) 立刻读出。捷径：h = −b/(2a)，再把 x = h 代回原式算出 k。",
  },
];

// The 专题 card of the v14 batch: the interactive 二次函数入门 page
// itself, stored as contentHtml (same mechanism as the v13 tutorial
// cards). slot is null in the SEED_CARDS_V14 sense — its content comes
// from readSeedPageV14, not from an image.
const QUAD_LAB_CARD: {
  title: string;
  categoryName: string;
  points: string;
} = {
  title: "二次函数入门：拖一拖看抛物线",
  categoryName: "函数",
  points:
    "会动的二次函数实验室：拖动 a、b、c 三根滑杆，抛物线、对称轴、顶点和交点全都实时跟着变；还有对称轴与顶点式怎么算、配方法五步、顶点式专区和随堂练习。就是之前单独做的那个网页，原样收进空间——点开在空间里直接玩，不用跳出去；原来的网页一点没动。",
};

const cardContentResponse = z.object({
  kind: z.enum(["page", "comic", "none"]),
  html: z.string().nullable(),
  pages: z.array(z.string()),
});

// ---------- practice seeds (2026-11-25, batches A–D) ----------
// Three questions per card: 基础题 (direct application), 变式题
// (new numbers / new phrasing), 应用或易错题. Every answer was
// computed and checked by hand before being written here; answers
// carry the result plus one or two key steps. The seedPractice
// action fills a card's practice only while it is still empty, so
// practice a user typed or edited is never overwritten.
type PracticeDef = {
  title: string;
  items: { q: string; a: string }[];
};

const PRACTICE_A: PracticeDef[] = [
  {
    title: "差的平方：用面积看懂 (a − b)²",
    items: [
      { q: "计算 (7 − 3)²，并用公式展开验算。", a: "(7 − 3)² = 4² = 16；公式展开：49 − 2×7×3 + 9 = 49 − 42 + 9 = 16，对上了。" },
      { q: "用公式展开 (x − 5)²。", a: "x² − 10x + 25。中间项 2ab = 2·x·5 = 10x，前面带负号。" },
      { q: "(a − b)² 能不能直接写成 a² − b²？用 a = 5、b = 2 验算看看。", a: "不能。(5 − 2)² = 9，而 5² − 2² = 21；公式里中间项 −2ab 不能丢：25 − 20 + 4 = 9。" },
    ],
  },
  {
    title: "和的平方：(a + b)² 的面积图",
    items: [
      { q: "用公式展开 (x + 4)²。", a: "x² + 8x + 16。中间项 2ab = 2·x·4 = 8x。" },
      { q: "把 21 拆成 20 + 1，用公式算 21²。", a: "(20 + 1)² = 400 + 2×20×1 + 1 = 400 + 40 + 1 = 441。" },
      { q: "(3 + 2)² 有人写成 3² + 2² = 13，对吗？", a: "不对，漏了中间项 2ab：9 + 12 + 4 = 25，和 (3 + 2)² = 5² = 25 对上。" },
    ],
  },
  {
    title: "完全平方公式速算：接近整百、整千的数",
    items: [
      { q: "计算 103²。", a: "(100 + 3)² = 10000 + 600 + 9 = 10609。" },
      { q: "计算 997²。", a: "(1000 − 3)² = 1000000 − 6000 + 9 = 994009。" },
      { q: "算 99² 时有人算成 100² − 1² = 9999，对吗？", a: "不对，漏了中间项：(100 − 1)² = 10000 − 200 + 1 = 9801。" },
    ],
  },
  {
    title: "平方差公式：a² − b² = (a + b)(a − b)",
    items: [
      { q: "把 52 × 48 写成 (50 + 2)(50 − 2)，用平方差公式计算。", a: "50² − 2² = 2500 − 4 = 2496。" },
      { q: "分解因式：x² − 36。", a: "(x + 6)(x − 6)。36 是 6²，套平方差公式。" },
      { q: "计算 201² − 199²。", a: "(201 + 199) × (201 − 199) = 400 × 2 = 800。直接平方再减要算很久，公式一下就好。" },
    ],
  },
  {
    title: "因式分解：十字相乘法",
    items: [
      { q: "分解因式：x² + 7x + 12。", a: "找 3 和 4：3 + 4 = 7、3 × 4 = 12，所以是 (x + 3)(x + 4)。" },
      { q: "分解因式：x² − 2x − 15。", a: "找 −5 和 3：−5 + 3 = −2、−5 × 3 = −15，所以是 (x − 5)(x + 3)。" },
      { q: "分解 x² + 5x − 6 时有人写 (x + 2)(x + 3)，对吗？", a: "不对，2 × 3 = 6 ≠ −6。要找 6 和 −1：(x + 6)(x − 1)，展开验算正好是 x² + 5x − 6。" },
    ],
  },
  {
    title: "提公因式法：先找公因式",
    items: [
      { q: "分解因式：6x + 9。", a: "公因式是 3：3(2x + 3)。展开验算 6x + 9 ✓。" },
      { q: "分解因式：4a² − 8a。", a: "公因式是 4a（系数最大公约数 4，字母 a 取最低次）：4a(a − 2)。" },
      { q: "分解 3x² + 6x，提成 3x(x + 2) 和提成 3(x² + 2x)，哪个提干净了？", a: "3x(x + 2) 提干净了。3(x² + 2x) 的括号里还有公因式 x 没提出来。" },
    ],
  },
  {
    title: "搞定带符号的括号：两种方法大对决",
    items: [
      { q: "化简：4 − 3(2x − 1)。", a: "把 −3 一起乘进去：4 − 6x + 3 = 7 − 6x。注意 (−3) × (−1) = +3。" },
      { q: "解方程：6 − 2(2x − 3) = 10。", a: "去括号：6 − 4x + 6 = 10，合并得 −4x = −2，x = 1/2。验算：6 − 2×(1 − 3) = 6 + 4 = 10 ✓。" },
      { q: "化简 3 − (x − 5) 时有人写 3 − x − 5，对吗？", a: "不对。括号前是负号，−5 要变 +5：3 − x + 5 = 8 − x。" },
    ],
  },
  {
    title: "去括号：−2(x−2) 先变成 −(2x−4)",
    items: [
      { q: "化简：5x − 3(x − 1)。", a: "先乘进去：5x − 3x + 3 = 2x + 3。" },
      { q: "计算：7 − 2(3 − x)。", a: "7 − 6 + 2x = 1 + 2x。注意 (−2) × (−x) = +2x。" },
      { q: "化简 −(4 − 2x) 时有人写 −4 − 2x，对吗？", a: "不对。负号入内每项变号：−4 + 2x。" },
    ],
  },
  {
    title: "去括号规则：负号入内，每项变号",
    items: [
      { q: "化简：−(3a + 2b)。", a: "−3a − 2b。每一项都变号。" },
      { q: "化简：8 − (2x − 3)。", a: "8 − 2x + 3 = 11 − 2x。−3 变成了 +3。" },
      { q: "化简 10 − 2(x + 4) 时有人得 10 − 2x + 8，对吗？", a: "不对，(−2) × (+4) = −8：10 − 2x − 8 = 2 − 2x。" },
    ],
  },
  {
    title: "解方程基本功：合并同类项",
    items: [
      { q: "化简：5x + 3 − 2x + 7。", a: "x 项合并、常数归堆：3x + 10。" },
      { q: "解方程：2x + 5x − 3 = 18。", a: "合并得 7x = 21，x = 3。验算：6 + 15 − 3 = 18 ✓。" },
      { q: "解方程 −x = −8，x 等于几？有人答 −8。", a: "x = 8。两边同除以 −1，符号别弄丢。" },
    ],
  },
  {
    title: "带括号的方程：完整例题",
    items: [
      { q: "解方程：2(x + 3) = 14。", a: "去括号：2x + 6 = 14，x = 4。验算：2 × 7 = 14 ✓。" },
      { q: "解方程：4x − 2(x − 5) = 12。", a: "去括号：4x − 2x + 10 = 12，2x = 2，x = 1。验算：4 − 2×(−4) = 4 + 8 = 12 ✓。" },
      { q: "解方程 3(x − 2) = 2x 时，有人去括号写成 3x − 2，对吗？", a: "不对，3 × (−2) = −6：3x − 6 = 2x，x = 6。验算：3 × 4 = 12 = 2 × 6 ✓。" },
    ],
  },
  {
    title: "解一元一次不等式：把 x 挪到右边",
    items: [
      { q: "解不等式：8 − 2x < 4。", a: "把 x 挪到右边：8 − 4 < 2x，4 < 2x，x > 2。全程没除以负数，不用变号。" },
      { q: "解不等式：20 − 5x > 5。", a: "20 − 5 > 5x，15 > 5x，x < 3。" },
      { q: "解 −3x > 9 时有人直接写 x > −3，对吗？", a: "不对。两边除以 −3 必须变号：x < −3。" },
    ],
  },
  {
    title: "符号乘法口诀：同号得正，异号得负",
    items: [
      { q: "计算：(−4) × (−6) 和 (−4) × 6。", a: "同号得正：24；异号得负：−24。" },
      { q: "化简：−3(2x − 5)。", a: "−6x + 15。注意 (−3) × (−5) = +15，负负得正。" },
      { q: "(−2) × (−3) × (−1) 等于几？有人答 6。", a: "先算 (−2) × (−3) = 6，再 × (−1) = −6。三个负数连乘，结果是负数。" },
    ],
  },
  {
    title: "一类方程：ax + b(c − x) = d",
    items: [
      { q: "解方程：3x + 2(5 − x) = 12。", a: "去括号：3x + 10 − 2x = 12，x = 2。验算：6 + 2×3 = 12 ✓。" },
      { q: "解方程：x + 3(6 − x) = 10。", a: "去括号：x + 18 − 3x = 10，−2x = −8，x = 4。验算：4 + 3×2 = 10 ✓。" },
      { q: "钢笔 5 元一支、铅笔 2 元一支，共买 8 支花了 31 元。设钢笔 x 支，列出 ax + b(c − x) = d 型的方程并求解。", a: "5x + 2(8 − x) = 31。去括号：5x + 16 − 2x = 31，3x = 15，x = 5 支。验算：25 + 2×3 = 31 ✓。" },
    ],
  },
  {
    title: "不等式移项，符号不变",
    items: [
      { q: "解不等式：6 + 4x > 22。", a: "移项：4x > 22 − 6 = 16，x > 4。不等号方向没变。" },
      { q: "解不等式：9 − 2x ≥ 3（把 x 挪到右边做）。", a: "9 − 3 ≥ 2x，6 ≥ 2x，x ≤ 3。" },
      { q: "解不等式：5x − 3 < 2x + 9。", a: "移项：5x − 2x < 9 + 3，3x < 12，x < 4。移项只让被移的项变号，不等号本身不变。" },
    ],
  },
  {
    title: "二元一次方程组：加减消元法",
    items: [
      { q: "解方程组：x + y = 10，x − y = 2。", a: "两式相加消 y：2x = 12，x = 6；代回去 y = 4。验算：6 + 4 = 10，6 − 4 = 2 ✓。" },
      { q: "解方程组：2x + y = 11，x − y = 4。", a: "两式相加：3x = 15，x = 5；代回去 y = 1。验算：10 + 1 = 11，5 − 1 = 4 ✓。" },
      { q: "解方程组 3x + 2y = 16、x + 2y = 8 时，两式相加还是相减能消元？消哪个？", a: "y 的系数都是 2，两式相减消 y：2x = 8，x = 4；再代回去得 y = 2。验算：12 + 4 = 16 ✓。" },
    ],
  },
  {
    title: "不等式三条基本性质",
    items: [
      { q: "由 x + 3 > 8，两边减 3，得什么？", a: "x > 5。两边加减同一个数，方向不变（性质1）。" },
      { q: "由 −4x < 12，求 x。", a: "两边除以 −4 要变号（性质3）：x > −3。" },
      { q: "由 2x > 6 得 x > 3，由 −2x > 6 得 x < −3。第二个为什么要变号？", a: "第一个除以正数 2，方向不变（性质2）；第二个除以负数 −2，方向必须改变（性质3）。" },
    ],
  },
  {
    title: "一元一次不等式：解法五步加数轴解集",
    items: [
      { q: "解不等式 3x − 5 > 4，并说说数轴上怎么画。", a: "3x > 9，x > 3。数轴上在 3 处画空心圈，向右画线。" },
      { q: "解不等式 2(x − 1) ≤ 6，并说说数轴上怎么画。", a: "去括号：2x − 2 ≤ 6，2x ≤ 8，x ≤ 4。数轴上在 4 处画实心点，向左画线。" },
      { q: "解不等式：−x + 4 ≥ 7。", a: "移项：−x ≥ 3，两边除以 −1 变号：x ≤ −3。" },
    ],
  },
  {
    title: "不等式组：解集口诀",
    items: [
      { q: "解不等式组：x > 1 且 x > 4。", a: "同大取大：x > 4。" },
      { q: "解不等式组：x ≥ −1 且 x < 3。", a: "大小小大中间找：−1 ≤ x < 3。" },
      { q: "不等式组 x > 6 且 x < 2 有解吗？", a: "没有。大大小小无处找，无解。" },
    ],
  },
  {
    title: "认识不等号：五种符号",
    items: [
      { q: "用符号表示：a 不小于 5；b 不超过 12。", a: "a ≥ 5；b ≤ 12。「不小于」就是大于或等于，「不超过」就是小于或等于。" },
      { q: "x ≤ 7 表示 x 最大可以是几？", a: "7。≤ 带等号，可以相等。" },
      { q: "有人把「不超过」写成 ≥，对吗？", a: "不对。不超过是 ≤（最多到这个数）；≥ 是不低于（最少是这个数），别弄反。" },
    ],
  },
  {
    title: "不等式的整数解：正整数解和最大整数解",
    items: [
      { q: "写出 x < 4 的全部正整数解。", a: "1、2、3。0 不是正整数，4 取不到。" },
      { q: "解不等式 3x − 2 ≤ 10，并求它的最大整数解。", a: "3x ≤ 12，x ≤ 4，最大整数解是 4。" },
      { q: "x ≤ 5 的非负整数解有几个？有人答 5 个。", a: "0、1、2、3、4、5，共 6 个，别漏掉 0。" },
    ],
  },
  {
    title: "不等式组例题：数轴上找公共部分",
    items: [
      { q: "解不等式组：x − 1 > 2 且 x ≤ 6。", a: "先分别解：x > 3，x ≤ 6。公共部分：3 < x ≤ 6。" },
      { q: "解不等式组：2x > 4 且 3x ≤ 12。", a: "先分别解：x > 2，x ≤ 4。公共部分：2 < x ≤ 4。" },
      { q: "不等式组 x > 5 且 x < 3 的公共部分是什么？", a: "没有公共部分，所以不等式组无解。" },
    ],
  },
];

const PRACTICE_B: PracticeDef[] = [
  {
    title: "减正数 = 加负数：数轴魔法",
    items: [
      { q: "把 9 − 4 改写成加法，再计算。", a: "9 + (−4) = 5。减正数等于加它的相反数。" },
      { q: "计算：3 − 8。", a: "3 + (−8) = −5。数轴上从 3 向左走 8，落到 −5。" },
      { q: "计算 −6 − (−2) 时有人写 −8，对吗？", a: "不对。减去一个负数等于加上正数：−6 + 2 = −4。" },
    ],
  },
  {
    title: "等差数列：通项公式与求和",
    items: [
      { q: "数列 5, 9, 13, 17, … 求第 6 项。", a: "公差是 4，第 6 项 = 5 + (6 − 1) × 4 = 25。" },
      { q: "数列 3, 7, 11, 15, … 求前 5 项的和。", a: "第 5 项 = 3 + 4 × 4 = 19，和 = 5 × (3 + 19) ÷ 2 = 55。" },
      { q: "求数列 2, 5, 8, 11, … 的第 10 项，有人算 2 + 10 × 3 = 32，对吗？", a: "不对。从第 1 项出发只走 9 个间隔：2 + 9 × 3 = 29。" },
    ],
  },
  {
    title: "等差数列像种树：为什么是 (n − 1)",
    items: [
      { q: "一排树每隔 3 米种一棵，从第 1 棵走到第 5 棵，一共走多少米？", a: "5 棵树只有 4 个间隔：4 × 3 = 12 米。" },
      { q: "数列第一项是 7、公差是 3，把它想成种树，求第 8 项。", a: "走到第 8 项只跨 7 个间隔：7 + 7 × 3 = 28。" },
      { q: "通项公式里为什么是 (n − 1)，不是 n？", a: "第 1 项是起点，还没走任何间隔；到第 n 项只跨过 n − 1 个间隔，就像 n 棵树只有 n − 1 个间隔。" },
    ],
  },
  {
    title: "正数前面的\"+\"号可以省略",
    items: [
      { q: "把 +7 和 +15 写成简化的样子。", a: "7 和 15。正数前面的 + 号可以直接省掉。" },
      { q: "简化并计算：+9 + (+4)。", a: "9 + 4 = 13。开头的 + 省掉，中间的加号保留。" },
      { q: "+10 + (+5) 有人简化成 105，对吗？", a: "不对。中间的 + 是加号不能省：10 + 5 = 15。" },
    ],
  },
  {
    title: "有理数全家福：分类图",
    items: [
      { q: "−3 属于哪几类数？（整数？负数？有理数？）", a: "−3 是负整数，也是有理数。" },
      { q: "0 是正数吗？它属于有理数吗？", a: "0 既不是正数也不是负数；0 是整数，属于有理数。" },
      { q: "−2.5 是整数吗？是负分数吗？", a: "不是整数。它是负分数（有限小数能化成分数），也是有理数。" },
    ],
  },
  {
    title: "相反数与绝对值",
    items: [
      { q: "−7 的相反数和绝对值分别是多少？", a: "相反数是 7，绝对值 |−7| = 7。" },
      { q: "一个数的绝对值是 6，这个数可能是几？", a: "6 或 −6。数轴上到原点距离是 6 的点有两个。" },
      { q: "|−3| 有人答 −3，对吗？", a: "不对。绝对值是到原点的距离，永远不会是负数：|−3| = 3。" },
    ],
  },
  {
    title: "有理数加减法：同号异号分开算",
    items: [
      { q: "计算：(−4) + (−9)。", a: "同号相加，取负号、绝对值相加：−13。" },
      { q: "计算：(−11) + 6。", a: "异号相加，取绝对值较大的 − 号，绝对值相减：−5。" },
      { q: "计算 4 − (−7) 时有人得 −3，对吗？", a: "不对。减负数变加正数：4 + 7 = 11。" },
    ],
  },
  {
    title: "有理数乘除法：先定符号再算数",
    items: [
      { q: "计算：(−5) × (−3)。", a: "同号得正：15。" },
      { q: "计算：(−18) ÷ 3。", a: "异号得负：−6。" },
      { q: "计算：(−2) × 3 × (−1)。", a: "一步步来：(−2) × 3 = −6，−6 × (−1) = 6。" },
    ],
  },
  {
    title: "平方根与算术平方根",
    items: [
      { q: "49 的平方根和算术平方根分别是多少？", a: "平方根是 ±7（两个），算术平方根是 7（正的那个）。" },
      { q: "√81 等于几？81 的平方根呢？", a: "√81 = 9；81 的平方根是 ±9。根号 √ 默认只取正的。" },
      { q: "−4 有平方根吗？", a: "没有。负数没有平方根，根号下面的数不能是负数。" },
    ],
  },
  {
    title: "开平方：先背平方数表",
    items: [
      { q: "√121 等于几？", a: "11。因为 11² = 121，反着查平方数表。" },
      { q: "√196 等于几？", a: "14。因为 14² = 196。" },
      { q: "√60 在哪两个整数之间？", a: "7² = 49 < 60 < 64 = 8²，所以在 7 和 8 之间。" },
    ],
  },
  {
    title: "二次根式化简与加减乘除",
    items: [
      { q: "化简：√20。", a: "√20 = √(4 × 5) = 2√5。把平方数 4 开出来。" },
      { q: "计算：√27 + √3。", a: "先化简 √27 = 3√3，再合并：3√3 + √3 = 4√3。" },
      { q: "√2 + √3 能合并成 √5 吗？", a: "不能。根号里的数不同不能直接合并：√2 + √3 ≈ 1.414 + 1.732 = 3.146，而 √5 ≈ 2.236，不相等。" },
    ],
  },
  {
    title: "立方根：负数也有份",
    items: [
      { q: "³√64 等于几？", a: "4。因为 4³ = 64。" },
      { q: "³√(−27) 等于几？", a: "−3。因为 (−3)³ = −27。负数也有立方根。" },
      { q: "³√8 有人写 ±2，对吗？", a: "不对。立方根只有一个：2。写 ± 是平方根的记法。" },
    ],
  },
  {
    title: "牛吃草问题：草在长，牛在吃",
    items: [
      { q: "牧场原有草量 60 份，每周新长 10 份，15 头牛每周共吃 15 份，能吃几周？", a: "设吃 t 周：60 + 10t = 15t，60 = 5t，t = 12 周。" },
      { q: "还是这片牧场（原有 60 份、每周长 10 份），换成 20 头牛，能吃几周？", a: "60 + 10t = 20t，60 = 10t，t = 6 周。" },
      { q: "有人算牛吃草时直接拿 60 ÷ 15 = 4 周，对吗？", a: "不对，他忘了草还在长。总草量 = 原有草量 + 生长的草，要列 60 + 10t = 15t，得 12 周。" },
    ],
  },
  {
    title: "存钱大作战：列不等式",
    items: [
      { q: "小丽有 20 元，每天存 4 元，存 x 天后要超过 36 元。列不等式，并求最少存几天。", a: "20 + 4x > 36，4x > 16，x > 4，所以至少存 5 天。" },
      { q: "承上题：如果目标改成「至少 36 元」，最少存几天？答案和上题一样吗？", a: "20 + 4x ≥ 36，x ≥ 4，至少 4 天。不一样：「超过」不含等于，「至少」含等于。" },
      { q: "「攒够 50 元以上」列式时用 > 还是 ≥？", a: "用 ≥。「以上」包含 50 本身。" },
    ],
  },
  {
    title: "植树问题：间隔数 = 棵数 − 1",
    items: [
      { q: "一条路的一边每隔 5 米种一棵树，两端都种，共种 9 棵。这条路长多少米？", a: "9 棵树有 8 个间隔：8 × 5 = 40 米。" },
      { q: "路长 60 米，每隔 6 米种一棵树，两端都种，一共种几棵？", a: "间隔数 = 60 ÷ 6 = 10，棵数 = 10 + 1 = 11 棵。" },
      { q: "圆形花坛周围种了 12 棵树，相邻两棵之间算一个间隔，一共有几个间隔？", a: "12 个。围成一圈时棵数 = 间隔数，和直路上不一样。" },
    ],
  },
  {
    title: "鸡兔同笼：假设法",
    items: [
      { q: "鸡兔同笼共 10 只，脚共 28 只。鸡、兔各几只？", a: "假设全是鸡：脚只有 20 只，差 8 只；每换一只兔多 2 只脚，兔 = 8 ÷ 2 = 4 只，鸡 = 6 只。验算：6×2 + 4×4 = 28 ✓。" },
      { q: "鸡兔同笼共 20 只，脚共 54 只。鸡、兔各几只？", a: "假设全是鸡：脚 40 只，差 14 只，兔 = 14 ÷ 2 = 7 只，鸡 = 13 只。验算：13×2 + 7×4 = 54 ✓。" },
      { q: "用假设法时，有人把差的脚数除以 4 得到兔数，对吗？", a: "不对。每把一只鸡换成一只兔，脚多 4 − 2 = 2 只，要除以 2，不是 4。" },
    ],
  },
  {
    title: "牛吃草：设份数列方程组",
    items: [
      { q: "一片牧场可供 10 头牛吃 20 天，或 15 头牛吃 10 天。设原有草量 x 份、每天新长 y 份，列方程组并求解。", a: "x + 20y = 10 × 20 = 200，x + 10y = 15 × 10 = 150。两式相减：10y = 50，y = 5；再得 x = 100。" },
      { q: "承上题（原有草 100 份、每天长 5 份）：这片牧场最多养几头牛，草永远吃不完？", a: "每天新长的 5 份正好够 5 头牛吃，所以最多 5 头。" },
      { q: "列牛吃草方程组时，右边为什么写「牛头数 × 天数」？", a: "每头牛每天吃 1 份，头数 × 天数就是一共吃掉的份数；它必须等于原有草量 + 新长草量。" },
    ],
  },
  {
    title: "牛吃草：什么时候草吃不完",
    items: [
      { q: "原有草量 90 份，每天新长 10 份，12 头牛来吃，能吃几天？", a: "t = 90 ÷ (12 − 10) = 45 天。老本除以每天净消耗。" },
      { q: "还是这片牧场（原有 90 份、每天长 10 份），换成 9 头牛，草吃得完吗？", a: "吃不完。9 < 10，每天吃的比新长的还少，草只会越来越多。" },
      { q: "原有草 50 份、每天长 8 份，正好 8 头牛吃，草会吃完吗？", a: "不会。每天吃掉的正好等于新长的，老本一直不动，永远吃不完。" },
    ],
  },
  {
    title: "勾股定理应用：梯子靠墙",
    items: [
      { q: "一架梯子长 10 米，斜靠在墙上，梯子脚离墙 6 米。梯子顶到地面多高？", a: "高 = √(10² − 6²) = √64 = 8 米。" },
      { q: "一架梯子长 13 米，梯子顶到地面 12 米。梯子脚离墙多远？", a: "距离 = √(13² − 12²) = √25 = 5 米。" },
      { q: "算梯子高度时有人用 √(10² + 6²)，对吗？", a: "不对。梯子是斜边，求直角边要用减法：√(10² − 6²) = 8。" },
    ],
  },
  {
    title: "列不等式：关键词定方向",
    items: [
      { q: "「身高至少 1.4 米才能玩这个项目」，用不等式表示身高 h。", a: "h ≥ 1.4。「至少」用 ≥，含等于。" },
      { q: "「电梯限重 500 千克」，用不等式表示重量 w。", a: "w ≤ 500。「限重」就是不超过，用 ≤。" },
      { q: "「温度不低于 −2℃」有人写成 t > −2，对吗？", a: "不对。「不低于」含等于：t ≥ −2。" },
    ],
  },
];

const PRACTICE_C: PracticeDef[] = [
  {
    title: "什么是同旁内角",
    items: [
      { q: "两条平行线被截线所截，一组同旁内角中一个是 70°，另一个是多少度？", a: "110°。两直线平行时同旁内角互补：180° − 70° = 110°。" },
      { q: "两条平行线被截线所截，一组同旁内角中一个是另一个的 2 倍，两个角各是多少度？", a: "设小的为 x：x + 2x = 180°，x = 60°，另一个是 120°。" },
      { q: "同旁内角一定相等吗？", a: "不一定。只有两直线平行时它们才互补；不平行时既不相等也不互补。" },
    ],
  },
  {
    title: "平行四边形的同旁内角互补",
    items: [
      { q: "平行四边形 ABCD 中 ∠A = 65°，求 ∠B。", a: "∠B = 115°。相邻的角是同旁内角，互补：180° − 65° = 115°。" },
      { q: "承上题（∠A = 65°），再求 ∠C 和 ∠D。", a: "对角相等：∠C = ∠A = 65°，∠D = ∠B = 115°。验算：65 + 115 + 65 + 115 = 360° ✓。" },
      { q: "平行四边形中 ∠A = 80°，有人说 ∠B 也是 80°，对吗？", a: "不对。相邻角互补，∠B = 100°；相等的是对角。" },
    ],
  },
  {
    title: "全等三角形判定五法",
    items: [
      { q: "两个三角形的三条边分别对应相等，能判定全等吗？用哪个方法？", a: "能，用 SSS。" },
      { q: "两个三角形的两条边和它们的夹角对应相等，用哪个方法判定全等？", a: "SAS。注意必须是夹角，不是随便哪个角。" },
      { q: "两边和其中一边的对角对应相等（SSA），能判定全等吗？", a: "不能。SSA 不在五法里，这样的两个三角形可能长得不一样。" },
    ],
  },
  {
    title: "线段加减：由 AE + CD = AD 推出 AC = AE",
    items: [
      { q: "已知 AE + CD = AD，AC + CD = AD。能推出哪两条线段相等？", a: "AC = AE。两式都等于 AD，也就是 AE 和 AC 加上同一段 CD 结果相同。" },
      { q: "承上题：若 AE = 5、CD = 2，先求 AD，再求 AC。", a: "AD = AE + CD = 7；AC = AD − CD = 7 − 2 = 5，正好和 AE 相等。" },
      { q: "看到 AE + CD = AD，有人直接说 AE = AD，对吗？", a: "不对，CD 还占着一份。只能说 AE = AD − CD。" },
    ],
  },
  {
    title: "叠在一起的三角形：分开画，对应看",
    items: [
      { q: "△ABC 和 △DEF 叠放在一起，AB 与 DE 是对应边，AB = 6。DE 是多少？", a: "6。先把两个三角形分开画，对应边相等。" },
      { q: "分开画之后，已经找到一对对应边相等、一对对应角相等，想用 SAS 判定全等，还差什么？", a: "还差一对对应边相等，并且这两条边要正好夹着那对已知的角。" },
      { q: "两个三角形叠在一起，看起来一样大，就能说它们全等吗？", a: "不能。必须凑齐 SSS、SAS、ASA、AAS、HL 中的一整组条件，眼睛看的不算数。" },
    ],
  },
  {
    title: "公共边：风筝形里的对角线",
    items: [
      { q: "风筝形 ABCD 中 AB = AD、CB = CD，△ABC 和 △ADC 全等吗？为什么？", a: "全等。AC 是两个三角形的公共边，三边对应相等，用 SSS。" },
      { q: "承上题：证出全等后，能推出哪一对角相等？", a: "∠B = ∠D（对应角相等），还能推出 ∠BAC = ∠DAC。" },
      { q: "公共边需要在题目给出的条件里找吗？", a: "不用。公共边就画在图里，是两个三角形共用的隐藏条件，做题时要自己找出来。" },
    ],
  },
  {
    title: "全等对应关系：看字母顺序，不看位置",
    items: [
      { q: "△ABC ≌ △DEF，边 AB 对应哪条边？", a: "DE。按字母顺序 A↔D、B↔E，所以 AB↔DE。" },
      { q: "承上题：若 DE = 7、∠B = 50°，求 AB 和 ∠E。", a: "AB = DE = 7；∠E = ∠B = 50°。对应边、对应角相等。" },
      { q: "△ABC ≌ △EFD 中，有人说 BC 对应 ED，对吗？", a: "不对。B↔F、C↔D，BC 对应 FD，不能看图形位置猜。" },
    ],
  },
  {
    title: "想证线段相等：先证两个三角形全等",
    items: [
      { q: "要证线段 AD = AE，第一步应该做什么？", a: "先看 AD、AE 分别在哪个三角形里，想办法证这两个三角形全等，对应边自然相等。" },
      { q: "已知 AB = AC、∠B = ∠C，还有公共角 ∠A，用哪个方法证 △ACD ≌ △ABE？", a: "ASA：∠C、夹边 AC、∠A 分别对应 ∠B、夹边 AB、∠A。" },
      { q: "证出两个三角形全等后，任意两条边都相等吗？", a: "不是。只有对应边才相等，要按对应关系去找。" },
    ],
  },
  {
    title: "平行四边形内错角相等",
    items: [
      { q: "平行四边形 ABCD 中 AB ∥ CD，对角线 AC 是截线，∠BAC = 35°。求 ∠DCA。", a: "∠DCA = 35°。它们是 AB、CD 被 AC 所截的内错角，平行时相等。" },
      { q: "平行四边形 ABCD 中 AD ∥ BC，对角线 BD 是截线，∠ADB = 28°。求 ∠DBC。", a: "∠DBC = 28°，同样是内错角相等。" },
      { q: "内错角相等需要什么前提？", a: "两条直线平行。不平行时，内错角不一定相等。" },
    ],
  },
  {
    title: "平行线判定：内错角相等，两直线平行",
    items: [
      { q: "直线 a、b 被一条截线所截，一组内错角都是 65°。a 和 b 平行吗？", a: "平行。内错角相等，两直线平行。" },
      { q: "一组内错角分别是 70° 和 80°，能判定两直线平行吗？", a: "不能。内错角不相等，判定不成立，这两条直线不平行。" },
      { q: "「平行 → 内错角相等」和「内错角相等 → 平行」有什么区别？", a: "前者是性质：已知平行，推出角相等；后者是判定：已知角相等，推出平行。方向正好相反，别用反了。" },
    ],
  },
  {
    title: "勾股定理：a² + b² = c²",
    items: [
      { q: "直角三角形的两条直角边是 6 和 8，斜边是多少？", a: "√(6² + 8²) = √100 = 10。" },
      { q: "直角三角形的斜边是 15，一条直角边是 9，另一条直角边是多少？", a: "√(15² − 9²) = √144 = 12。求直角边用减法。" },
      { q: "直角边是 5 和 12 时，有人把斜边算成 5 + 12 = 17，对吗？", a: "不对。要先平方、再相加、再开方：√(25 + 144) = √169 = 13。" },
    ],
  },
  {
    title: "勾股逆定理：判断是不是直角三角形",
    items: [
      { q: "三条边是 9、12、15 的三角形，是直角三角形吗？", a: "是。9² + 12² = 81 + 144 = 225 = 15² ✓。" },
      { q: "三条边是 7、24、25 的三角形，是直角三角形吗？", a: "是。7² + 24² = 49 + 576 = 625 = 25² ✓。" },
      { q: "三条边是 4、5、6 的三角形，有人算 4² + 5² = 41、6² = 36，就说是直角三角形，对吗？", a: "不对。41 ≠ 36，不满足 a² + b² = c²，不是直角三角形。判断时 c 要取最长边。" },
    ],
  },
  {
    title: "平面直角坐标系：横轴、纵轴和原点",
    items: [
      { q: "点 P(4, 3) 表示从原点怎么走能到达？", a: "先向右走 4，再向上走 3。坐标先横后纵。" },
      { q: "点 Q(−2, 5) 在第几象限？", a: "第二象限。横坐标负、纵坐标正：(−, +)。" },
      { q: "(3, 0) 和 (0, 3) 是同一个点吗？", a: "不是。(3, 0) 在 x 轴上，(0, 3) 在 y 轴上，坐标的顺序不能换。" },
    ],
  },
  {
    title: "四个象限的符号规律",
    items: [
      { q: "点 (−4, −6) 在第几象限？", a: "第三象限，符号是 (−, −)。" },
      { q: "点 (7, −1) 在第几象限？", a: "第四象限，符号是 (+, −)。" },
      { q: "点 (0, 5) 在第几象限？", a: "哪个象限都不在。它在 y 轴上，坐标轴上的点不属于任何象限。" },
    ],
  },
  {
    title: "点到两轴的距离：取绝对值",
    items: [
      { q: "点 P(5, −2) 到 x 轴、y 轴的距离各是多少？", a: "到 x 轴的距离是 |−2| = 2，到 y 轴的距离是 |5| = 5。" },
      { q: "点 Q(−6, −8) 到 x 轴、y 轴的距离各是多少？", a: "到 x 轴 8，到 y 轴 6。距离取绝对值，永远不是负数。" },
      { q: "点 (−3, 4) 到 x 轴的距离，有人答 3，对吗？", a: "不对。到 x 轴看纵坐标：|4| = 4；3 是到 y 轴的距离，别看反了。" },
    ],
  },
  {
    title: "对称点坐标：谁对称谁变号",
    items: [
      { q: "点 (3, −2) 关于 x 轴的对称点是什么？", a: "(3, 2)。关于 x 轴对称：横坐标不变，纵坐标变号。" },
      { q: "点 (−5, 4) 关于原点的对称点是什么？", a: "(5, −4)。关于原点对称：两个坐标都变号。" },
      { q: "点 (2, 6) 关于 y 轴的对称点，有人写 (2, −6)，对吗？", a: "不对。关于 y 轴是横坐标变号：(−2, 6)。(2, −6) 是关于 x 轴的对称点。" },
    ],
  },
  {
    title: "什么是向量：有大小又有方向",
    items: [
      { q: "下面哪个是向量：一个人的身高 170 厘米，还是「从家向东走 500 米」？", a: "「向东走 500 米」是向量（位移），它有大小又有方向；身高只有大小，是数量。" },
      { q: "向量 a→ 的模是 5，b→ 与 a→ 是相等向量，b→ 的模是多少？", a: "5。相等向量大小相等、方向相同，模当然相等。" },
      { q: "零向量的模是多少？它的方向呢？", a: "模是 0，方向任意（没有确定的方向）。" },
    ],
  },
  {
    title: "向量的加法和减法：首尾相连",
    items: [
      { q: "a→ = (1, 2)，b→ = (3, 1)，求 a→ + b→。", a: "(4, 3)。坐标分别相加：1 + 3 = 4，2 + 1 = 3。" },
      { q: "承上题：求 a→ − b→。", a: "(−2, 1)。坐标分别相减：1 − 3 = −2，2 − 1 = 1。" },
      { q: "用三角形法则做向量加法时，第二个向量应该怎么放？", a: "把它的起点搬到第一个向量的终点，首尾相连；两个向量放成同起点，用的是平行四边形法则，别混了。" },
    ],
  },
  {
    title: "向量的坐标、模和数乘",
    items: [
      { q: "a→ = (6, 8)，求 |a→|。", a: "√(6² + 8²) = √100 = 10。用勾股定理算模。" },
      { q: "a→ = (2, −1)，求 3a→ 和 −2a→。", a: "3a→ = (6, −3)；−2a→ = (−4, 2)。数乘就是每个坐标都乘这个数。" },
      { q: "a→ = (3, 4) 的模，有人算 3 + 4 = 7，对吗？", a: "不对。模用勾股定理：√(3² + 4²) = √25 = 5。" },
    ],
  },
  {
    title: "向量的数量积：算夹角、判垂直",
    items: [
      { q: "a→ = (2, 3)，b→ = (4, 1)，求 a→ · b→。", a: "2 × 4 + 3 × 1 = 8 + 3 = 11。对应坐标相乘再相加。" },
      { q: "a→ = (3, −2)，b→ = (2, 3)，这两个向量垂直吗？", a: "垂直。数量积 = 3 × 2 + (−2) × 3 = 0，数量积为 0 就互相垂直。" },
      { q: "数量积 a→ · b→ 算出来的结果是向量还是数？", a: "是一个数（所以叫数量积），不是向量。" },
    ],
  },
];

const PRACTICE_D: PracticeDef[] = [
  {
    title: "封装：把秘密藏进盒子里",
    items: [
      { q: "判断对错：遥控小车里，电池和马达属于内部（Private），遥控器属于外部（Public）。", a: "对。内部细节藏起来，只留遥控器这个开关给外面用。" },
      { q: "思考题：为什么用电视机的人只需要会用遥控器，不用懂里面的线路？", a: "因为电视机把内部线路封装起来了，只留出遥控器和按钮这些接口。会用接口就能用，不必知道内部怎么工作。" },
      { q: "判断对错：封装就是把东西全部锁死，让谁都不能用。", a: "错。封装是藏起内部细节，但会留出 Public 接口给外面正常使用。" },
    ],
  },
  {
    title: "类与对象：模板和实例",
    items: [
      { q: "填空：Dog 是 ___，按它造出来的「刀盾狗」是 ___。（填「类」或「对象」）", a: "Dog 是类（模板）；「刀盾狗」是对象（实例）。" },
      { q: "看描述说结果：Dog 类有属性 name、age，方法 bark()。对象「刀盾狗」的 name 是刀盾狗、age 是 2。它的两个属性值分别是什么？bark() 算属性还是方法？", a: "name = 刀盾狗，age = 2；bark() 是方法（能做的动作），不是属性。" },
      { q: "判断对错：哈士奇、柴犬都是狗，所以「类」就是某一条具体的狗。", a: "错。类是模板，具体的一条狗才是对象。" },
    ],
  },
  {
    title: "抽象与类：模板是怎么来的",
    items: [
      { q: "思考题：苹果、香蕉、梨被抽象成「水果」类，提炼出的共同点是什么？", a: "共同点是「都能吃」。抽象就是抓住共同点，再把它们定成类的属性和方法。" },
      { q: "填空：做月饼先要有模具。抽象就像先做出一个 ___，再用它造出许多 ___。", a: "先做出一个模板（类），再造出许多对象。" },
      { q: "判断对错：抽象就是把东西越说越模糊、把细节全都扔掉。", a: "错。抽象是抓住共同点、去掉各自不同的细节，留下规律做成模板，不是乱扔。" },
    ],
  },
  {
    title: "面向对象三要素：封装、继承、多态",
    items: [
      { q: "填空：「子类自动拥有父类的属性和方法」是三要素里的哪一个？", a: "继承。比如学生、员工都继承「人类」，人类会的东西他们都会。" },
      { q: "思考题：小狗的「叫」是汪汪，小猫的「叫」是喵喵。同一个方法，不同对象做起来样子不同，这是哪一个要素？", a: "多态。" },
      { q: "判断对错：子类继承父类之后，就不能再有自己的新本领了。", a: "错。子类在拥有父类属性和方法的基础上，还能加自己的新本领。" },
    ],
  },
  {
    title: "类是模具，对象是产品",
    items: [
      { q: "看代码说结果：class Cat 里有 __init__(self, name, color)，执行 cat1 = Cat(\"汤姆\", \"黑色\") 后，cat1 的 name 和 color 是什么？", a: "name 是「汤姆」，color 是「黑色」。创建对象时 __init__ 自动运行，把传进来的值赋给属性。" },
      { q: "思考题：同一个 Cat 类造出 cat1 汤姆（黑色）和 cat2 泡面（白色），它们是同一个对象吗？", a: "不是。是两个不同的对象，只是出自同一个类，属性值各不相同，就像同一个模具压出的两个产品。" },
      { q: "判断对错：一个类只能造出一个对象。", a: "错。一个模具可以生产许多产品，一个类可以创建很多对象。" },
    ],
  },
  {
    title: "Python 符号通关：点号、括号、冒号",
    items: [
      { q: "看代码说结果：cat1.meow() 里，点号 . 和小括号 () 分别是什么意思？", a: "点号是「访问它里面的东西」，这里访问 cat1 的 meow 方法；小括号是「启动这个动作」，千万不能忘。" },
      { q: "填空：# 后面写的是 ___，程序运行时会理它吗？", a: "# 后面是注释，写给人看的，运行时不理它。" },
      { q: "判断对错：self.name = name 里的等号 = 是「判断两个东西相等」的意思。", a: "错。= 是赋值：把右边传进来的值装进左边的属性里。" },
    ],
  },
];

// Practice for the v11 整式运算 cards (2026-11-25, batch E): 基础 /
// 变式 / 易错 one each, questions and answers verbatim from the brief
// (every result re-checked by expansion before being written here).
const PRACTICE_E: PracticeDef[] = [
  {
    title: "同底数幂相乘：底数不变，指数相加",
    items: [
      { q: "3^2 × 3^5 = ？", a: "3^7 = 2187。指数相加：2 + 5 = 7。" },
      { q: "x^3 · x^4 · x = ？", a: "x^8。注意 x 本身是 x^1，指数 3 + 4 + 1 = 8。" },
      { q: "2^3 × 3^2 能直接用这个公式吗？", a: "不能。底数不同（一个 2 一个 3），要分别算：8 × 9 = 72。" },
    ],
  },
  {
    title: "幂的乘方与积的乘方",
    items: [
      { q: "(5^2)^3 = ？", a: "5^6 = 15625。指数相乘：2 × 3 = 6。" },
      { q: "(2x)^3 = ？", a: "8x^3。2 和 x 都要立方：2^3 = 8，x^3 照写。" },
      { q: "(a^2)^3 和 a^2 · a^3 结果一样吗？", a: "不一样。(a^2)^3 = a^6（乘指数）；a^2 · a^3 = a^5（加指数）。" },
    ],
  },
  {
    title: "单项式乘除：系数和字母分开算",
    items: [
      { q: "3x^2 · 4x^3 = ？", a: "12x^5。系数 3 × 4 = 12，x 的指数 2 + 3 = 5。" },
      { q: "(−2a) · 5ab = ？", a: "−10a^2 b。系数 −2 × 5 = −10；a 的指数 1 + 1 = 2；b 照抄。" },
      { q: "12x^5 ÷ 3x^2 = ？", a: "4x^3。系数 12 ÷ 3 = 4；指数是相减 5 − 2 = 3，不是相除。" },
    ],
  },
  {
    title: "多项式乘多项式：一项一项乘，不重不漏",
    items: [
      { q: "(x + 2)(x + 3) = ？", a: "x^2 + 5x + 6。x·x = x^2；x·3 + 2·x = 5x；2·3 = 6。" },
      { q: "(2x − 1)(x + 3) = ？", a: "2x^2 + 5x − 3。2x·x = 2x^2；2x·3 − 1·x = 5x；(−1)·3 = −3。" },
      { q: "(x + 4)(x − 4) 的最后一项是 +16 还是 −16？", a: "−16。4 × (−4) = −16，异号得负；整个结果是 x^2 − 16。" },
    ],
  },
];

// Practice for the v14 二次函数 cards (2026-11-29, batch F): 基础 /
// 变式 / 易错 one each. Every answer computed and checked by hand
// (roots verified by substitution, vertex forms by expansion).
const PRACTICE_F: PracticeDef[] = [
  {
    title: "二次函数是什么：抛物线长什么样",
    items: [
      { q: "在 y = 2x² + 4x − 1 中，a、b、c 分别是几？", a: "a = 2（站在 x² 前面），b = 4（站在 x 前面），c = −1（单独的数，连符号一起读）。" },
      { q: "y = −x² + 3 里 b 是几？a 和 c 呢？", a: "没有一次项，b = 0；a = −1（x² 前面是 −1，1 可以不写），c = 3。" },
      { q: "y = 3x + 2 是二次函数吗？为什么？", a: "不是。它没有 x² 项（a = 0），是一次函数，图像是直线不是抛物线。" },
    ],
  },
  {
    title: "对称轴公式：x = −b/(2a)",
    items: [
      { q: "求 y = x² + 4x + 1 的对称轴。", a: "x = −b/(2a) = −4 ÷ (2×1) = −2，对称轴是直线 x = −2。" },
      { q: "求 y = 2x² − 8x + 3 的对称轴。", a: "x = −(−8) ÷ (2×2) = 8 ÷ 4 = 2，对称轴是直线 x = 2。b 是 −8，−b 要先变号成 8。" },
      { q: "抛物线的对称轴是 x = 1，点 (0, 5) 在抛物线上，它关于对称轴的对称点是哪个？y 是几？", a: "(2, 5)。(0, 5) 在轴左边 1 格，对称点在轴右边 1 格，x = 2；轴两边等距离的点 y 一样高，还是 5。" },
    ],
  },
  {
    title: "顶点与顶点式：直接读顶点",
    items: [
      { q: "y = (x − 3)² + 2 的顶点和对称轴分别是？", a: "顶点 (3, 2)，对称轴 x = 3。h = 3、k = 2，直接读。" },
      { q: "y = 2(x + 1)² − 5 的顶点是 (1, −5) 吗？", a: "不是。(x + 1)² 要看成 (x − (−1))²，h = −1（变号读），顶点是 (−1, −5)；k = −5 原样读，这部分对了。" },
      { q: "一个二次函数的顶点是 (2, −3)、a = 1，写出它的顶点式。", a: "y = (x − 2)² − 3。h = 2 写成 (x − 2)，k = −3 照符号写在最后。" },
    ],
  },
  {
    title: "开口方向和宽窄：全看 a",
    items: [
      { q: "y = −3x² + 1 开口向哪？顶点是最高点还是最低点？", a: "a = −3 < 0，开口向下，顶点是最高点，函数有最大值。" },
      { q: "y = x² 和 y = 3x²，谁的开口更窄？", a: "y = 3x² 更窄。|a| 越大开口越窄：3 > 1，所以 3x² 窄。" },
      { q: "把 y = −x² 的 a 改成 −0.5，开口方向变吗？宽窄呢？", a: "方向不变，a 还是负数，仍然开口向下；|a| 从 1 变成 0.5，变小了，开口变宽。" },
    ],
  },
  {
    title: "判别式 Δ：和 x 轴碰几次",
    items: [
      { q: "y = x² − 4x + 4 与 x 轴碰几次？", a: "Δ = (−4)² − 4×1×4 = 16 − 16 = 0，碰 1 次（顶点正好落在 x 轴上）。" },
      { q: "y = x² + 2x + 5 与 x 轴碰几次？", a: "Δ = 2² − 4×1×5 = 4 − 20 = −16 < 0，不碰，没有交点。" },
      { q: "y = x² − 5x + 6 和 x 轴的两个交点是哪两个？", a: "Δ = 25 − 24 = 1 > 0，碰 2 次。解 x² − 5x + 6 = 0 得 x = 2 和 x = 3（代回验算：4 − 10 + 6 = 0 ✓，9 − 15 + 6 = 0 ✓），交点是 (2, 0) 和 (3, 0)。" },
    ],
  },
  {
    title: "配方法：一般式变顶点式",
    items: [
      { q: "用配方法把 y = x² + 6x + 5 化成顶点式，并读出顶点。", a: "加 (6÷2)² = 9 再减 9：(x² + 6x + 9) − 9 + 5 = (x + 3)² − 4，顶点 (−3, −4)。展开验算：x² + 6x + 9 − 4 = x² + 6x + 5 ✓。" },
      { q: "用捷径法求 y = x² − 4x + 3 的顶点。", a: "h = −b/(2a) = 4 ÷ 2 = 2；把 x = 2 代回：k = 4 − 8 + 3 = −1。顶点 (2, −1)。" },
      { q: "配方时 x² − 2x 要加几才能凑成完全平方？加了以后还要做什么？", a: "加 (−2 ÷ 2)² = 1，凑成 (x − 1)²。加了 1 必须再减 1，式子的值才不变——只加不减是最常见的错。" },
    ],
  },
];

const PRACTICE_BATCHES: ReadonlyArray<{
  key: string;
  defs: PracticeDef[];
}> = [
  { key: "practice_seeded_a", defs: PRACTICE_A },
  { key: "practice_seeded_b", defs: PRACTICE_B },
  { key: "practice_seeded_c", defs: PRACTICE_C },
  { key: "practice_seeded_d", defs: PRACTICE_D },
  { key: "practice_seeded_e", defs: PRACTICE_E },
  { key: "practice_seeded_f", defs: PRACTICE_F },
];

// ---------- helpers ----------

import type { Ctx } from "@hatch/space-sdk";

async function buildLibrary(ctx: Ctx): Promise<z.infer<typeof libraryResponse>> {
  const db = ctx.db<typeof schema>();
  const catRows = await db
    .select()
    .from(schema.categories)
    .orderBy(asc(schema.categories.sortOrder), asc(schema.categories.id));
  const cardRows = await db
    .select()
    .from(schema.cards)
    .orderBy(desc(schema.cards.createdAt), desc(schema.cards.id));

  const counts = new Map<number, number>();
  for (const row of cardRows) {
    counts.set(row.categoryId, (counts.get(row.categoryId) ?? 0) + 1);
  }

  const cards: z.infer<typeof cardShape>[] = [];
  for (const row of cardRows) {
    cards.push({
      id: row.id,
      title: row.title,
      points: row.points,
      category_id: row.categoryId,
      image_url: row.imageBlobKey
        ? await ctx.blobs.getUrl(row.imageBlobKey)
        : null,
      link_url: row.linkUrl,
      content_kind: contentKindOf(row),
      page_count: parsePages(row.pages).length,
      practice: parsePractice(row.practice),
      created_at: row.createdAt.toISOString(),
    });
  }

  return {
    categories: catRows.map((row) => ({
      id: row.id,
      name: row.name,
      color: row.color,
      card_count: counts.get(row.id) ?? 0,
    })),
    cards,
  };
}

async function requireCategory(ctx: Ctx, categoryId: number) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.categories)
    .where(eq(schema.categories.id, categoryId))
    .limit(1);
  const cat = rows[0];
  if (!cat) throw new Error("所选分类不存在，请重新选一个分类。");
  return cat;
}

async function storeImage(
  ctx: Ctx,
  image: z.infer<typeof imageInput>,
): Promise<string> {
  if (!IMAGE_MIMES.includes(image.mimeType)) {
    throw new Error("图片只支持 JPG、PNG 或 WebP 格式。");
  }
  const key = `cards/${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const bytes = Buffer.from(image.dataBase64, "base64");
  await ctx.blobs.put(key, bytes, { contentType: image.mimeType });
  return key;
}

async function cardOut(
  ctx: Ctx,
  row: typeof schema.cards.$inferSelect,
): Promise<z.infer<typeof cardShape>> {
  return {
    id: row.id,
    title: row.title,
    points: row.points,
    category_id: row.categoryId,
    image_url: row.imageBlobKey
      ? await ctx.blobs.getUrl(row.imageBlobKey)
      : null,
    link_url: row.linkUrl,
    content_kind: contentKindOf(row),
    page_count: parsePages(row.pages).length,
    practice: parsePractice(row.practice),
    created_at: row.createdAt.toISOString(),
  };
}

export const Actions = {
  getLibrary: defineAction({
    description:
      "读取全部数学知识卡和分类（含每类的卡片数），按分类顺序和卡片最新优先返回，供首页展示与筛选。",
    request: z.object({}),
    response: libraryResponse,
    handler: async (ctx): Promise<z.infer<typeof libraryResponse>> => {
      return await buildLibrary(ctx);
    },
  }),

  seedLibrary: defineAction({
    description:
      "首次使用时放入预置的 6 个分类和 4 张起始知识卡（三张用用户发来的原图，和的平方卡用重画的干净面积示意图）；只在从未播种过时执行，重复调用不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImages],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v2"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      // Preset categories (skip any that somehow already exist).
      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      // Starter cards, with the user's original images as blobs.
      const { images } = await ctx.executePrivileged(
        privileged.readSeedImages,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      let seededCards = 0;
      const existingCards = await db
        .select({ id: schema.cards.id })
        .from(schema.cards)
        .limit(1);
      if (existingCards.length === 0) {
        for (const def of SEED_CARDS) {
          const cat = catByName.get(def.categoryName);
          if (!cat) continue;
          let blobKey: string | null = null;
          const img = imageBySlot.get(def.slot);
          if (img) {
            blobKey = `cards/seed-${def.slot}`;
            await ctx.blobs.put(
              blobKey,
              Buffer.from(img.dataBase64, "base64"),
              { contentType: img.mimeType },
            );
          }
          await db.insert(schema.cards).values({
            title: def.title,
            points: def.points,
            categoryId: cat.id,
            imageBlobKey: blobKey,
          });
          seededCards += 1;
        }
      } else {
        // Library was seeded by v1 with the video-screenshot photo for the
        // 和的平方 card. v2 replaces just that image in place: the seed blob
        // key is deterministic, so re-putting the clean diagram at the same
        // key swaps the picture without touching the card or its text.
        const img = imageBySlot.get("sumSquare");
        if (img) {
          await ctx.blobs.put(
            "cards/seed-sumSquare",
            Buffer.from(img.dataBase64, "base64"),
            { contentType: img.mimeType },
          );
        }
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v2", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV3: defineAction({
    description:
      "把 2026-11-25 用户发来的两批图片提炼成的 13 张新卡放入卡库（4 张成品教学图用原图、9 张重画干净示意图）；只在从未播种过 v3 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV3],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v3"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      // Categories these cards file under (normally already present from
      // the v1/v2 seed; insert any missing one without touching existing).
      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV3,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      // Skip any card whose title is already in the library, so a library
      // that somehow got these cards another way is never duplicated.
      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V3) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v3-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v3", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV4: defineAction({
    description:
      "把 2026-11-25 第三批图片提炼成的 6 张新卡放入卡库（3 张成品教学图用原图、3 张重画干净示意图）；只在从未播种过 v4 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV4],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v4"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV4,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V4) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v4-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v4", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV5: defineAction({
    description:
      "把 2026-11-25 第四批图片提炼成的 5 张新卡放入卡库（2 张成品教学图用原图、3 张重画干净示意图）；只在从未播种过 v5 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV5],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v5"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV5,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V5) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v5-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v5", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV6: defineAction({
    description:
      "把 2026-11-25 第五批里的 3 张数学卡放入卡库（配图全部重画成干净示意图；同批的 7 张编程图不入卡）；只在从未播种过 v6 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV6],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v6"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV6,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V6) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v6-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v6", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV7: defineAction({
    description:
      "把 2026-11-25 留下的 6 张编程卡（新分类「编程」）、最新一批 4 张卡和再下一批 1 张卡放入卡库（5 张成品图用原图、6 张重画干净示意图）；只在从未播种过 v7 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV7],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v7"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      // The new 编程 category the user asked for (skip if it somehow
      // already exists — e.g. the user added it by hand).
      const beforeCats = await db.select().from(schema.categories);
      if (!beforeCats.some((c) => c.name === "编程")) {
        const maxSort = beforeCats.reduce(
          (m, c) => Math.max(m, c.sortOrder),
          -1,
        );
        await db
          .insert(schema.categories)
          .values({ name: "编程", color: "amber", sortOrder: maxSort + 1 })
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV7,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V7) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v7-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v7", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV8: defineAction({
    description:
      "放入 2026-11-25 新补的 7 张卡（有理数 4 张、不等式 3 张，配图全部重画成干净示意图），并把两张配图是手写稿照片的旧卡（牛吃草：什么时候草吃不完、类是模具，对象是产品）换成重画版图片；只动仍挂着原播种图的那两张卡，标题、分类、要点一律不改；只在从未播种过 v8 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV8],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v8"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV8,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V8) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v8-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      // Swap the two handwritten-photo images for clean redraws. Only
      // the image_blob_key changes; the guard on fromKey means a card
      // the user has since edited or re-imaged is left exactly as is.
      for (const swap of IMAGE_SWAPS_V8) {
        const img = imageBySlot.get(swap.slot);
        if (!img) continue;
        const rows = await db
          .select()
          .from(schema.cards)
          .where(eq(schema.cards.title, swap.title));
        for (const row of rows) {
          if (row.imageBlobKey !== swap.fromKey) continue;
          await ctx.blobs.put(
            swap.toKey,
            Buffer.from(img.dataBase64, "base64"),
            { contentType: img.mimeType },
          );
          await db
            .update(schema.cards)
            .set({ imageBlobKey: swap.toKey })
            .where(eq(schema.cards.id, row.id));
        }
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v8", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV9: defineAction({
    description:
      "放入 2026-11-25 新补的 15 张卡（勾股定理 3 张、不等式 4 张、平面直角坐标系 4 张、平方根与立方根 4 张，配图全部重画成干净示意图）；只在从未播种过 v9 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV9],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v9"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV9,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V9) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v9-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v9", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV10: defineAction({
    description:
      "放入 2026-11-25 新补的 4 张向量卡（全部放「几何」，配图全部重画成干净示意图）；只在从未播种过 v10 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV10],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v10"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV10,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V10) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v10-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v10", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV11: defineAction({
    description:
      "放入 2026-11-25 新补的 4 张整式运算卡（新分类「整式运算」，配图全部重画成干净示意图）；只在从未播种过 v11 时执行，重复调用不会重复加卡、不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV11],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v11"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      // The new 整式运算 category the user asked for (skip if it
      // somehow already exists — e.g. the user added it by hand).
      // Orange is the one palette color no existing category uses.
      const beforeCats = await db.select().from(schema.categories);
      if (!beforeCats.some((c) => c.name === "整式运算")) {
        const maxSort = beforeCats.reduce(
          (m, c) => Math.max(m, c.sortOrder),
          -1,
        );
        await db
          .insert(schema.categories)
          .values({ name: "整式运算", color: "orange", sortOrder: maxSort + 1 })
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV11,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V11) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v11-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v11", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV12: defineAction({
    description:
      "放入 2026-11-25 用户给的 9 张链接卡（8 个自有站学习网页 + 1 个 GitHub 漫画数学仓库，新分类「数学漫画」）；只在从未播种过 v12 时执行，同名卡已存在则跳过，不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v12"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      // The new 数学漫画 category the user asked for (skip if it
      // somehow already exists — e.g. the user added it by hand).
      const beforeCats = await db.select().from(schema.categories);
      if (!beforeCats.some((c) => c.name === "数学漫画")) {
        const maxSort = beforeCats.reduce(
          (m, c) => Math.max(m, c.sortOrder),
          -1,
        );
        await db
          .insert(schema.categories)
          .values({ name: "数学漫画", color: "pink", sortOrder: maxSort + 1 })
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V12) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: null,
          linkUrl: def.linkUrl,
        });
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v12", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV13: defineAction({
    description:
      "放入 9 张专题卡：8 个教程的完整 HTML 存进空间内部（点开在空间里直接看/玩），漫画数学存 589 页页图清单（在空间里翻页读，图从 GitHub 仓库直读）；若同名 v12 外链卡已存在则替换掉，只在从未播种过 v13 时执行，不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedPagesV13],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v13"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      const beforeCats = await db.select().from(schema.categories);
      if (!beforeCats.some((c) => c.name === "数学漫画")) {
        const maxSort = beforeCats.reduce(
          (m, c) => Math.max(m, c.sortOrder),
          -1,
        );
        await db
          .insert(schema.categories)
          .values({ name: "数学漫画", color: "pink", sortOrder: maxSort + 1 })
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { pages, comicPages } = await ctx.executePrivileged(
        privileged.readSeedPagesV13,
        {},
      );
      const htmlBySlot = new Map(pages.map((p) => [p.slot, p.html]));

      // Replace, never duplicate: an earlier v12 link card with one of
      // these titles (link set, no stored content) is removed so the
      // wall never shows both versions.
      const existing = await db.select().from(schema.cards);
      const existingByTitle = new Map(existing.map((c) => [c.title, c]));
      for (const def of SEED_CARDS_V13) {
        const old = existingByTitle.get(def.title);
        if (old && old.linkUrl && !old.contentHtml && !old.pages) {
          await db.delete(schema.cards).where(eq(schema.cards.id, old.id));
          existingByTitle.delete(def.title);
        }
      }

      let seededCards = 0;
      for (const def of SEED_CARDS_V13) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingByTitle.has(def.title)) continue;
        if (def.slot === null) {
          if (comicPages.length === 0) continue;
          await db.insert(schema.cards).values({
            title: def.title,
            points: def.points,
            categoryId: cat.id,
            imageBlobKey: null,
            pages: JSON.stringify(comicPages),
          });
        } else {
          const html = htmlBySlot.get(def.slot);
          if (!html) continue;
          await db.insert(schema.cards).values({
            title: def.title,
            points: def.points,
            categoryId: cat.id,
            imageBlobKey: null,
            contentHtml: html,
          });
        }
        seededCards += 1;
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v13", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  seedLibraryV14: defineAction({
    description:
      "把二次函数归入本空间：新建分类「函数」，放入 6 张二次函数知识卡（配图全部重画成干净示意图），并把已做好的「二次函数入门」互动网页原样存成一张专题卡（在空间里点开就能拖滑杆玩）；原网页和它已发布的页面一律不动。只在从未播种过 v14 时执行，同名卡已存在则跳过，不会覆盖用户后来的修改。",
    request: z.object({}),
    response: seedResponse,
    privileged: [privileged.readSeedImagesV14, privileged.readSeedPageV14],
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const seededRows = await db
        .select()
        .from(schema.meta)
        .where(eq(schema.meta.key, "seeded_v14"))
        .limit(1);
      if (seededRows.length > 0) {
        return { seeded: false, seeded_cards: 0 };
      }

      for (const preset of PRESET_CATEGORIES) {
        await db
          .insert(schema.categories)
          .values(preset)
          .onConflictDoNothing();
      }
      // The new 函数 category (skip if it somehow already exists —
      // e.g. the user added it by hand). Blue matches the parabola
      // color used across the quadratic diagrams and page.
      const beforeCats = await db.select().from(schema.categories);
      if (!beforeCats.some((c) => c.name === "函数")) {
        const maxSort = beforeCats.reduce(
          (m, c) => Math.max(m, c.sortOrder),
          -1,
        );
        await db
          .insert(schema.categories)
          .values({ name: "函数", color: "blue", sortOrder: maxSort + 1 })
          .onConflictDoNothing();
      }
      const catRows = await db.select().from(schema.categories);
      const catByName = new Map(catRows.map((c) => [c.name, c]));

      const { images } = await ctx.executePrivileged(
        privileged.readSeedImagesV14,
        {},
      );
      const imageBySlot = new Map(images.map((i) => [i.slot, i]));

      const existingTitles = new Set(
        (await db.select({ title: schema.cards.title }).from(schema.cards)).map(
          (r) => r.title,
        ),
      );

      let seededCards = 0;
      for (const def of SEED_CARDS_V14) {
        const cat = catByName.get(def.categoryName);
        if (!cat || existingTitles.has(def.title)) continue;
        let blobKey: string | null = null;
        const img = imageBySlot.get(def.slot);
        if (img) {
          blobKey = `cards/seed-v14-${def.slot}`;
          await ctx.blobs.put(blobKey, Buffer.from(img.dataBase64, "base64"), {
            contentType: img.mimeType,
          });
        }
        await db.insert(schema.cards).values({
          title: def.title,
          points: def.points,
          categoryId: cat.id,
          imageBlobKey: blobKey,
        });
        seededCards += 1;
      }

      // The interactive lab as a 专题 card: a copy of the page's HTML
      // stored on the card (read-only source; the original page and
      // its published copy stay exactly as they are).
      const labCat = catByName.get(QUAD_LAB_CARD.categoryName);
      if (labCat && !existingTitles.has(QUAD_LAB_CARD.title)) {
        const { html } = await ctx.executePrivileged(
          privileged.readSeedPageV14,
          {},
        );
        if (html) {
          await db.insert(schema.cards).values({
            title: QUAD_LAB_CARD.title,
            points: QUAD_LAB_CARD.points,
            categoryId: labCat.id,
            imageBlobKey: null,
            contentHtml: html,
          });
          seededCards += 1;
        }
      }

      await db
        .insert(schema.meta)
        .values({ key: "seeded_v14", value: "1" })
        .onConflictDoNothing();
      ctx.invalidateQueries();
      return { seeded: true, seeded_cards: seededCards };
    },
  }),

  getCardContent: defineAction({
    description:
      "读取一张专题卡的内部内容：教程卡返回存好的完整 HTML（前端用沙箱 iframe 打开），漫画卡返回页图文件名清单（前端按顺序从 GitHub 仓库直读翻页）；普通卡返回 none。",
    request: z.object({ id: z.number().int().positive() }),
    response: cardContentResponse,
    handler: async (ctx, args): Promise<z.infer<typeof cardContentResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.cards)
        .where(eq(schema.cards.id, args.id))
        .limit(1);
      const row = rows[0];
      if (!row) throw new Error("这张卡片已经不存在了。");
      if (row.pages) {
        return { kind: "comic" as const, html: null, pages: parsePages(row.pages) };
      }
      if (row.contentHtml) {
        return { kind: "page" as const, html: row.contentHtml, pages: [] };
      }
      return { kind: "none" as const, html: null, pages: [] };
    },
  }),

  seedPractice: defineAction({
    description:
      "给六批共 78 张卡补上每张 3 道练习题（批次 A 乘法公式/因式分解/方程、B 数与计算/应用题、C 几何、D 编程、E 整式运算、F 函数·二次函数）；每批只播一次（meta 标记），且只给练习还为空的卡填写，用户自己写过或改过的练习不会被覆盖，其他字段一律不动。",
    request: z.object({}),
    response: seedResponse,
    handler: async (ctx): Promise<z.infer<typeof seedResponse>> => {
      const db = ctx.db<typeof schema>();
      const allCards = await db
        .select({
          id: schema.cards.id,
          title: schema.cards.title,
          practice: schema.cards.practice,
        })
        .from(schema.cards);
      const byTitle = new Map(allCards.map((c) => [c.title, c]));

      let filled = 0;
      for (const batch of PRACTICE_BATCHES) {
        const flag = await db
          .select()
          .from(schema.meta)
          .where(eq(schema.meta.key, batch.key))
          .limit(1);
        if (flag.length > 0) continue;
        for (const def of batch.defs) {
          const card = byTitle.get(def.title);
          if (!card) continue;
          if (parsePractice(card.practice).length > 0) continue;
          await db
            .update(schema.cards)
            .set({ practice: JSON.stringify(def.items) })
            .where(eq(schema.cards.id, card.id));
          filled += 1;
        }
        await db
          .insert(schema.meta)
          .values({ key: batch.key, value: "1" })
          .onConflictDoNothing();
      }
      if (filled > 0) ctx.invalidateQueries();
      return { seeded: filled > 0, seeded_cards: filled };
    },
  }),

  addCategory: defineAction({
    description: "新增一个知识分类，颜色按色板自动轮换分配。",
    request: z.object({
      name: z.string().trim().min(1, "分类名不能为空").max(30),
    }),
    response: categoryResponse,
    handler: async (ctx, args): Promise<z.infer<typeof categoryResponse>> => {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.categories);
      if (existing.some((c) => c.name === args.name)) {
        throw new Error("已经有这个分类啦，换个名字试试。");
      }
      const maxSort = existing.reduce((m, c) => Math.max(m, c.sortOrder), -1);
      const color = PALETTE[existing.length % PALETTE.length] ?? "orange";
      const inserted = await db
        .insert(schema.categories)
        .values({ name: args.name, color, sortOrder: maxSort + 1 })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error("addCategory: insert returned no rows");
      ctx.invalidateQueries();
      return {
        category: { id: row.id, name: row.name, color: row.color, card_count: 0 },
      };
    },
  }),

  renameCategory: defineAction({
    description: "给一个分类改名。",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1, "分类名不能为空").max(30),
    }),
    response: doneResponse,
    handler: async (ctx, args): Promise<z.infer<typeof doneResponse>> => {
      const db = ctx.db<typeof schema>();
      const cat = await requireCategory(ctx, args.id);
      const all = await db.select().from(schema.categories);
      if (all.some((c) => c.id !== args.id && c.name === args.name)) {
        throw new Error("已经有这个分类啦，换个名字试试。");
      }
      void cat;
      await db
        .update(schema.categories)
        .set({ name: args.name })
        .where(eq(schema.categories.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  deleteCategory: defineAction({
    description:
      "删除一个分类；分类里还有卡片时会拒绝，并提示先移走或删掉卡片。",
    request: z.object({ id: z.number().int().positive() }),
    response: doneResponse,
    handler: async (ctx, args): Promise<z.infer<typeof doneResponse>> => {
      const db = ctx.db<typeof schema>();
      const cat = await requireCategory(ctx, args.id);
      const cardsInCat = await db
        .select({ id: schema.cards.id })
        .from(schema.cards)
        .where(eq(schema.cards.categoryId, args.id));
      if (cardsInCat.length > 0) {
        throw new Error(
          `「${cat.name}」里还有 ${cardsInCat.length} 张卡片，先把卡片改到别的分类或删掉，再来删这个分类。`,
        );
      }
      await db
        .delete(schema.categories)
        .where(eq(schema.categories.id, args.id));
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),

  addCard: defineAction({
    description:
      "新增一张知识卡：标题、分类、要点文字，可带一张知识点总结图（base64）和可选的练习题（practiceText 一行一题，答案跟在「答：」后面）。",
    request: z.object({
      title: z.string().trim().min(1, "标题不能为空").max(120),
      points: z.string().trim().max(2000).default(""),
      categoryId: z.number().int().positive(),
      image: imageInput.nullable().default(null),
      practiceText: z.string().trim().max(6000).default(""),
      linkUrl: z
        .string()
        .trim()
        .max(1000)
        .refine(
          (v) => v === "" || /^https?:\/\//.test(v),
          "链接要以 http:// 或 https:// 开头",
        )
        .default(""),
    }),
    response: cardResponse,
    handler: async (ctx, args): Promise<z.infer<typeof cardResponse>> => {
      await requireCategory(ctx, args.categoryId);
      const db = ctx.db<typeof schema>();
      const blobKey = args.image ? await storeImage(ctx, args.image) : null;
      const inserted = await db
        .insert(schema.cards)
        .values({
          title: args.title,
          points: args.points,
          categoryId: args.categoryId,
          imageBlobKey: blobKey,
          linkUrl: args.linkUrl === "" ? null : args.linkUrl,
          practice: JSON.stringify(parsePracticeText(args.practiceText)),
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error("addCard: insert returned no rows");
      ctx.invalidateQueries();
      return { card: await cardOut(ctx, row) };
    },
  }),

  updateCard: defineAction({
    description:
      "编辑一张知识卡的标题、分类、要点和练习题（practiceText 一行一题，答案跟在「答：」后面，清空则去掉练习）；传了新图就换图，removeImage 为 true 就去掉图，都不传则保留原图。",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1, "标题不能为空").max(120),
      points: z.string().trim().max(2000).default(""),
      categoryId: z.number().int().positive(),
      image: imageInput.nullable().default(null),
      removeImage: z.boolean().default(false),
      practiceText: z.string().trim().max(6000).default(""),
      linkUrl: z
        .string()
        .trim()
        .max(1000)
        .refine(
          (v) => v === "" || /^https?:\/\//.test(v),
          "链接要以 http:// 或 https:// 开头",
        )
        .default(""),
    }),
    response: cardResponse,
    handler: async (ctx, args): Promise<z.infer<typeof cardResponse>> => {
      await requireCategory(ctx, args.categoryId);
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.cards)
        .where(eq(schema.cards.id, args.id))
        .limit(1);
      const existing = rows[0];
      if (!existing) throw new Error("这张卡片已经不存在了。");

      let blobKey = existing.imageBlobKey;
      if (args.image) {
        blobKey = await storeImage(ctx, args.image);
      } else if (args.removeImage) {
        blobKey = null;
      }
      const oldKey = existing.imageBlobKey;

      const updated = await db
        .update(schema.cards)
        .set({
          title: args.title,
          points: args.points,
          categoryId: args.categoryId,
          imageBlobKey: blobKey,
          linkUrl: args.linkUrl === "" ? null : args.linkUrl,
          practice: JSON.stringify(parsePracticeText(args.practiceText)),
          updatedAt: new Date(),
        })
        .where(eq(schema.cards.id, args.id))
        .returning();
      const row = updated[0];
      if (!row) throw new Error("updateCard: update returned no rows");

      if (oldKey && oldKey !== blobKey) {
        try {
          await ctx.blobs.delete(oldKey);
        } catch {
          // old blob cleanup is best-effort
        }
      }
      ctx.invalidateQueries();
      return { card: await cardOut(ctx, row) };
    },
  }),

  deleteCard: defineAction({
    description: "删除一张知识卡（连同它的图片）。",
    request: z.object({ id: z.number().int().positive() }),
    response: doneResponse,
    handler: async (ctx, args): Promise<z.infer<typeof doneResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.cards)
        .where(eq(schema.cards.id, args.id))
        .limit(1);
      const existing = rows[0];
      if (!existing) throw new Error("这张卡片已经不存在了。");
      await db.delete(schema.cards).where(eq(schema.cards.id, args.id));
      if (existing.imageBlobKey) {
        try {
          await ctx.blobs.delete(existing.imageBlobKey);
        } catch {
          // blob cleanup is best-effort
        }
      }
      ctx.invalidateQueries();
      return { ok: true as const };
    },
  }),
} satisfies ActionsModule;
