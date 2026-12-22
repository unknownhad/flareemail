// Runs on the LibreOffice WebAssembly thread, after ZetaJS has loaded.
// Only fixed virtual paths cross the boundary into the UNO file APIs.
Module.zetajs.then((zeta) => {
  const api = zeta.uno.com.sun.star;
  const desktop = api.frame.Desktop.create(zeta.getUnoComponentContext());
  const property = (Name, Value) => new api.beans.PropertyValue({ Name, Value });
  const formats = {
    odt: ["swriter", "writer8"], ods: ["scalc", "calc8"], odp: ["simpress", "impress8"],
    docx: ["swriter", "Office Open XML Text"], xlsx: ["scalc", "Calc MS Excel 2007 XML"],
    pptx: ["simpress", "Impress MS PowerPoint 2007 XML"],
  };
  let model, extension;
  zeta.mainPort.onmessage = ({ data }) => {
    try {
      if (data.action === "open" && !model && Object.hasOwn(formats, data.extension)) {
        extension = data.extension;
        const url = data.blank ? `private:factory/${formats[extension][0]}` : `file:///tmp/input.${extension}`;
        model = desktop.loadComponentFromURL(url, "_blank", 0, [
          property("MacroExecutionMode", api.document.MacroExecMode.NEVER_EXECUTE),
          property("UpdateDocMode", api.document.UpdateDocMode.NO_UPDATE),
          property("AsTemplate", true),
        ]);
        model.getCurrentController().getFrame().getContainerWindow().FullScreen = true;
        zeta.mainPort.postMessage("opened");
      } else if (data.action === "save" && model) {
        model.storeToURL(`file:///tmp/output.${extension}`, [
          property("Overwrite", true), property("FilterName", formats[extension][1]),
        ]);
        zeta.mainPort.postMessage("saved");
      }
    } catch {
      zeta.mainPort.postMessage("failed");
    }
  };
  zeta.mainPort.postMessage("ready");
});
