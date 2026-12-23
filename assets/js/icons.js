/* Gallery — inline icon helpers.
 * System icons use the bundled Material Symbols Rounded font (ligatures).
 * A few brand-specific glyphs from the reference design are drawn inline. */
(function (global) {
  'use strict';

  /** Material Symbol span. opts: { fill:boolean, cls:string, size:number, label:string } */
  function mi(name, opts) {
    opts = opts || {};
    var classes = ['mi'];
    if (opts.fill) classes.push('mi-fill');
    if (opts.cls) classes.push(opts.cls);
    var style = '';
    if (opts.size) style = ' style="font-size:' + Number(opts.size) + 'px"';
    var a11y = opts.label
      ? ' role="img" aria-label="' + escapeAttr(opts.label) + '"'
      : ' aria-hidden="true"';
    return '<span class="' + classes.join(' ') + '"' + style + a11y + '>' + name + '</span>';
  }

  function escapeAttr(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Circular sort/auto-group glyph used in the main header of the reference app. */
  function sortGlyph() {
    return (
      '<svg class="sort-glyph" width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
        '<path d="M20.7 9.7A9 9 0 1 1 14.3 3.31" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>' +
        '<path d="M12 12L18.7 5.3" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>' +
        '<path d="M15.2 5.4H18.8V9" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<circle cx="9.7" cy="7.5" r="0.95" fill="currentColor"/>' +
        '<circle cx="13.9" cy="6.6" r="0.72" fill="currentColor"/>' +
        '<circle cx="8" cy="11.2" r="0.8" fill="currentColor"/>' +
        '<circle cx="14.7" cy="12.5" r="0.7" fill="currentColor"/>' +
        '<circle cx="10.8" cy="15" r="0.7" fill="currentColor"/>' +
      '</svg>'
    );
  }

  /** The little golden VIP crown on the Ad-Free Experience row. */
  function crownVip() {
    return (
      '<svg class="crown-vip" width="30" height="34" viewBox="0 0 30 34" fill="none" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="crownGold" x1="15" y1="2" x2="15" y2="24" gradientUnits="userSpaceOnUse">' +
            '<stop offset="0" stop-color="#FFD25A"/>' +
            '<stop offset="1" stop-color="#F39A16"/>' +
          '</linearGradient>' +
        '</defs>' +
        '<path d="M4.2 20.8L2.6 8.9l6.6 4.4L15 4.2l5.8 9.1 6.6-4.4-1.6 11.9H4.2z" fill="url(#crownGold)"/>' +
        '<path d="M5 22.3h20" stroke="#F39A16" stroke-width="2.4" stroke-linecap="round"/>' +
        '<circle cx="2.7" cy="7.7" r="1.7" fill="#FFD25A"/>' +
        '<circle cx="15" cy="3.4" r="1.8" fill="#FFD25A"/>' +
        '<circle cx="27.3" cy="7.7" r="1.7" fill="#FFD25A"/>' +
        '<text x="15" y="32" text-anchor="middle" font-family="Gallery Sans, sans-serif" font-weight="700" font-size="7.4" letter-spacing="0.7" fill="#F5A623">VIP</text>' +
      '</svg>'
    );
  }

  /** Small pin used on pinned album covers. */
  function pinGlyph() {
    return (
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
        '<path d="M15.6 3.6l4.8 4.8-2.1 2.1-.7-.2-3.5 3.5.3 3.1-1.4 1.4-4.1-4.1-5.3 5.3-.9-.9 5.3-5.3-4.1-4.1 1.4-1.4 3.1.3 3.5-3.5-.2-.7 2.1-2.1z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>' +
      '</svg>'
    );
  }

  /** Mirror/flip glyph for the built-in editor. vertical=true flips top-to-bottom. */
  function flipGlyph(vertical) {
    if (vertical) {
      return '<svg class="act-glyph" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
        '<path d="M12 3v18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
        '<path d="M9 7L4 12l5 5V7zM15 7l5 5-5 5V7z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
        '<path d="M4 4c4 5 12 5 16 0" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
        '</svg>';
    }
    return '<svg class="act-glyph" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M3 12h18" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
      '<path d="M7 9l-5 3 5 3V9zM17 9l5 3-5 3V9z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' +
      '<path d="M4 5c5 3 5 11 0 14M20 5c-5 3-5 11 0 14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
      '</svg>';
  }

  /** Lightning bolt for camera flash state. */
  function flashGlyph(on) {
    return '<svg class="act-glyph" width="22" height="22" viewBox="0 0 24 24" fill="' + (on ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"' + (on ? '' : ' opacity="0.55"') + '>' +
      '<path d="M13 2L4.5 13.5H11L10 22l8.5-11.5H12L13 2z"/>' +
      '</svg>';
  }

  global.Icons = {
    mi: mi,
    sortGlyph: sortGlyph,
    crownVip: crownVip,
    pinGlyph: pinGlyph,
    flipGlyph: flipGlyph,
    flashGlyph: flashGlyph,
    escapeAttr: escapeAttr
  };
})(window);
