# gnome-rename-window-thumbnails 

![Screenshot](.github/images/screenshot.png)

<p align="center">
  <a href="https://extensions.gnome.org/extension/10079/rename-window-thumbnails/">
    <img alt="Get it on GNOME Extensions" width="228" src="https://raw.githubusercontent.com/andyholmes/gnome-shell-extensions-badge/master/get-it-on-ego.svg?sanitize=true"/>
  </a>
</p>

A GNOME Shell extension that allows to edit the titles of the window thumbnails in the Activities Overview.

## Installation

Install it from [GNOME Extensions](https://extensions.gnome.org/extension/10079/rename-window-thumbnails/).

### Manual installation

1. Download the zip from the [latest release](https://github.com/leonardozilli/gnome-rename-window-thumbnails/releases/latest) and extract it
2. Move the folder into `~/.local/share/gnome-shell/extensions/`
3. Compile the settings schema:
   ```sh
   glib-compile-schemas ~/.local/share/gnome-shell/extensions/rename-window-thumbnails@leonardozilli.it/schemas/
   ```
4. Restart GNOME Shell (log out and back in) and enable the extension in the Extensions app

## Usage

In the Activities Overview, hold `Ctrl` and click a window thumbnail to edit its title.

You probably want to use it with https://extensions.gnome.org/extension/1689/always-show-titles-in-overview/

> [!WARNING]
> Developed and tested on GNOME Shell 49. Compatibility with other versions is not guaranteed.
