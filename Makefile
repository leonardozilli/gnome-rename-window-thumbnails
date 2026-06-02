UUID = $(shell grep "uuid" metadata.json | sed -e 's/.*"uuid": "//' -e 's/",.*//')
ZIP_NAME = $(UUID).zip
ZIP_FILES = extension.js metadata.json LICENSE README.md

.PHONY: zip clean lint check

zip:
	rm -f $(ZIP_NAME)
	zip -r $(ZIP_NAME) $(ZIP_FILES)

clean:
	rm -f $(ZIP_NAME)

lint:
	./node_modules/.bin/eslint ./extension.js

check:
	uvx shexli $(ZIP_NAME)