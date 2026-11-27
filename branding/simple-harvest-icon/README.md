# Simple Harvest app icon

Source for the app icon. `simple-harvest-icon.svg` is the master (1024 grid, macOS margin) and
`simple-harvest-icon-1024.png` its render.

- Cows: the cow cut-out photo from the Kraft Family Dairies logo PDF (`cows.png`, rendered from the PDF's embedded
  image and its vector clip path; the logo's blue background and all lettering are left out).
- Ribbon: the logo's lower yellow ribbon, copied as vector paths (`ribbon.json`), stretched vertically to fit the
  crop icons. The ribbon lettering is removed.
- Crop icons: drawn as vector art in `make_icons.py` (corn kernel, corn plant, sorghum plant, wheat/barley/oats
  heads, alfalfa plant), in the logo's charcoal on the ribbon yellow.
- Title: "Simple Harvest" set under the ribbon in the logo's lettering (Times-style serif, regular weight, charcoal),
  converted to outlines so the SVG needs no font. Sizes of 48 px and below leave it out.

Regenerate every shipped file (needs `pip install cairosvg pillow fonttools` and a Times-style serif such as Liberation Serif):

    python3 branding/simple-harvest-icon/make_icons.py \
      --app-build app-work/build --favicon app-work/dist/favicon.svg \
      --master-dir branding/simple-harvest-icon

Outputs: `app-work/build/icon.icns` (Mac, used by `scripts/release-mac.sh` and the dev Dock icon),
`icon.ico` (Windows), `icon.png` (window icon) and `app-work/dist/favicon.svg`. The old icon is in `archive/old-icon/`.
