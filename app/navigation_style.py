"""Bento navigation surfaces, using the active wallpaper palette."""


def navigation_css(accent, foreground, muted, border):
    return f"""
.bocchi-tweaks-win overlay-split-view > * {{ background-color: transparent; }}
.bocchi-nav-sidebar {{ padding: 14px 10px; border-right: 1px solid {border}; }}
.bocchi-nav-sidebar > label {{ margin: 16px 10px 5px; color: {muted}; }}
button.bocchi-nav-btn {{
  background: transparent; color: {foreground}; border: none;
  border-radius: 14px; padding: 10px 12px; box-shadow: none;
}}
button.bocchi-nav-btn:hover {{ background: alpha({accent}, .10); }}
button.bocchi-nav-btn.active {{
  background: alpha({accent}, .22); color: {foreground}; font-weight: 700;
}}
button.bocchi-nav-btn:focus-visible {{ outline: 2px solid {accent}; }}
.bocchi-search-results {{ background: transparent; }}
.bocchi-search-results > row {{ border-radius: 10px; padding: 8px 10px; }}
.bocchi-search-results > row:selected {{ background: alpha({accent}, .22); }}
.bocchi-tweaks-win .bocchi-search-hit {{ outline: 2px solid {accent}; outline-offset: 3px; }}
"""
