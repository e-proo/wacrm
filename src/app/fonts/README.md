# Application fonts

The root layout loads two bundled variable WOFF2 fonts so starting or building the app does not depend on a Google Fonts response. The full font character maps are preserved; CSS still selects Inter for LTR and Noto Sans Arabic for RTL.

Both source fonts are SIL Open Font License 1.1. The unmodified font tables were packaged as WOFF2 with fontTools. Upstream [Google Fonts commit](https://github.com/google/fonts/tree/99c71a05dd6b9e1224bd42d3ecef52ad91f72f65/ofl):

| Bundled font | Upstream variable TTF | License |
| --- | --- | --- |
| `inter.woff2` | `ofl/inter/Inter[opsz,wght].ttf` | `inter-OFL.txt` |
| `noto-sans-arabic.woff2` | `ofl/notosansarabic/NotoSansArabic[wdth,wght].ttf` | `noto-sans-arabic-OFL.txt` |
