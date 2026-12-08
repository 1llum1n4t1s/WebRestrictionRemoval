// vitrina の撮影前フック（capture の id ごと）。
// popup は高さ 600px で撮るため、境目にかかる文字（色タブの注記など）が半分切れる。
// 下端で文字が切れる欄があるときだけ、その欄の下端までビューポートを伸ばして丸ごと写す。
// 合成の実UI枠（高さ 672px）を超える言語では、実UIがわずかに縮小される。
const POPUP_HEIGHT = 600;
const BOTTOM_GAP = 8;
const BLOCKS =".toggle-row, .feature-row, .grp--specimen";

async function keepLastBlockWhole({ page }) {
  const bottom = await page.evaluate(
    (selector, limit) => {
      const straddles = (r) => r.top < limit && r.bottom > limit;
      const hasCutText = (block) => {
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent.trim() || !node.parentElement.checkVisibility()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          if ([...range.getClientRects()].some(straddles)) return true;
        }
        return false;
      };
      const cut = [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility() && hasCutText(el));
      return Math.max(0, ...cut.map((el) => el.getBoundingClientRect().bottom));
    },
    BLOCKS,
    POPUP_HEIGHT,
  );
  // 合成の実UI枠は上下 1px の枠線ぶん画像の下端を隠すので、欄の下に余白を残す
  if (bottom) await page.setViewport({ ...page.viewport(), height: Math.ceil(bottom) + BOTTOM_GAP });
}

export default {
  "popup-tune": keepLastBlockWhole,
  "popup-youtube": keepLastBlockWhole,
  "popup-picker": keepLastBlockWhole,
};
