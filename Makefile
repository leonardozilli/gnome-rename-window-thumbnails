UUID = $(shell grep "uuid" metadata.json | sed -e 's/.*"uuid": "//' -e 's/",.*//')
ZIP_NAME = $(UUID).zip
ZIP_FILES = extension.js metadata.json LICENSE README.md schemas
INSTALL_DIR = $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: zip install clean lint check

zip:
	rm -f $(ZIP_NAME)
	zip -r $(ZIP_NAME) $(ZIP_FILES)

install:
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)"
	cp -r $(ZIP_FILES) "$(INSTALL_DIR)/"
	glib-compile-schemas "$(INSTALL_DIR)/schemas/"

clean:
	rm -f $(ZIP_NAME)

lint:
	./node_modules/.bin/eslint ./extension.js

check:
	uvx shexli $(ZIP_NAME)
