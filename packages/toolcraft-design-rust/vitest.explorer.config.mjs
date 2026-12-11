import {defineConfig} from "vitest/config";
import {fileURLToPath} from "node:url";
const path=name=>fileURLToPath(new URL(name,import.meta.url));
const suite=path("../toolcraft-design/src/explorer/keymap.test.ts");
export default defineConfig({
  plugins:[{name:"rust-explorer-reference",enforce:"pre",resolveId(name,importer){
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&["./test-fixtures.js","./render/test-fixtures.js"].includes(name))return path("dist/explorer-test-fixtures.js");
    if(importer===path("../toolcraft-design/src/explorer/demo.test.ts")&&name==="./demo.js")return path("dist/explorer-demo.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="./runtime.test-helpers.js")return path("dist/explorer-runtime-test-helpers.js");
    if(importer===path("../toolcraft-design/src/explorer/index.test.ts")&&name==="./index.js")return path("dist/explorer.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="./runtime.js")return path("dist/explorer-runtime.js");
    if(importer===path("../toolcraft-design/src/explorer/runtime.test.ts")&&name==="../terminal/driver.js")return path("dist/terminal-driver.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="./render/detail.js")return path("dist/explorer-detail.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="./render/pane.js")return path("dist/explorer-pane.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&["./reducer.js","../reducer.js"].includes(name))return path("dist/explorer-reducer.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/render/"))&&name==="./index.js")return path("dist/explorer-render.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/render/"))&&name==="./modal.js")return path("dist/explorer-modal.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/render/"))&&name==="./detail.js")return path("dist/explorer-detail.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/render/"))&&name==="./list.js")return path("dist/explorer-list.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/render/"))&&name==="./footer.js")return path("dist/explorer-footer.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/render/"))&&name==="./header.js")return path("dist/explorer-header.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/render/"))&&name==="./pane.js")return path("dist/explorer-pane.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&["./theme.js","../theme.js"].includes(name))return path("dist/explorer-theme.js");
    if(importer===path("../toolcraft-design/src/explorer/theme.test.ts")&&name==="../internal/theme-state.js")return path("dist/theme-state.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&["./detail-content.js","../detail-content.js"].includes(name))return path("dist/explorer-detail-content.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="../terminal-markdown/index.js")return path("dist/markdown.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="./jobs.js")return path("dist/explorer-jobs.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&["./filter.js","../filter.js"].includes(name))return path("dist/explorer-filter.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&["./layout.js","../layout.js"].includes(name))return path("dist/explorer-layout.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="./actions.js")return path("dist/explorer-actions.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&["./state.js","../state.js"].includes(name))return path("dist/explorer-state.js");
    if(importer?.startsWith(path("../toolcraft-design/src/explorer/"))&&name==="./keymap.js")return path("dist/explorer-keymap.js");
    if(importer===suite&&name==="../dashboard/terminal.js")return path("dist/dashboard-terminal.js");
  }}],
  test:{server:{deps:{inline:["toolcraft-design"]}},env:{FORCE_COLOR:process.env.FORCE_COLOR??"1"},include:[suite,path("../toolcraft-design/src/explorer/demo.test.ts"),path("tests/explorer-demo-lifecycle.vitest.mjs"),path("../toolcraft-design/src/explorer/index.test.ts"),path("tests/explorer-runtime-differential.vitest.mjs"),path("../toolcraft-design/src/explorer/runtime.test.ts"),path("../toolcraft-design/src/explorer/state.test.ts"),path("../toolcraft-design/src/explorer/panes.test.ts"),path("../toolcraft-design/src/explorer/layout.test.ts"),path("../toolcraft-design/src/explorer/actions.test.ts"),path("../toolcraft-design/src/explorer/filter.test.ts"),path("../toolcraft-design/src/explorer/reducer*.test.ts"),path("../toolcraft-design/src/explorer/render/list.test.ts"),path("../toolcraft-design/src/explorer/jobs.test.ts"),path("../toolcraft-design/src/explorer/detail-content.test.ts"),path("../toolcraft-design/src/explorer/render/detail.test.ts"),path("../toolcraft-design/src/explorer/render/detail-scroll.test.ts"),path("../toolcraft-design/src/explorer/render/modal.test.ts"),path("../toolcraft-design/src/explorer/theme.test.ts"),path("../toolcraft-design/src/explorer/render/integration.test.ts"),path("../toolcraft-design/src/explorer/render/header.test.ts"),path("../toolcraft-design/src/explorer/render/footer.test.ts")],environment:"node",fileParallelism:false,maxWorkers:1,pool:"forks",testTimeout:3000,cache:false}
});
