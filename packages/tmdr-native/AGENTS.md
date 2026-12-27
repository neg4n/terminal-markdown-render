This is a Blood package (`package.blood` + `.blood` files): the native tmdr runtime. Read DESIGN.md first.
Build: `export PATH=$HOME/.blood/bin:$PATH BLOOD_TOOLCHAIN_AUTO=1; blood check; blood build tmdr.main -o <out>`.
`gen/` holds the files scripts/build-native.mjs writes; `shim/` the C under web.h and plat.h, with one folder per system (`shim/macos/`).
