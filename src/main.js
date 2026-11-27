import { createApp } from 'vue'
import { ElButton, ElCheckbox, ElCheckboxGroup, ElDialog, ElIcon,
  ElInput, ElOption, ElPagination, ElPopover, ElProgress, ElSelect, ElSkeleton } from 'element-plus'
// Keep styles for locally imported components and message services here too.
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/checkbox-group/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/icon/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/pagination/style/css'
import 'element-plus/es/components/popover/style/css'
import 'element-plus/es/components/progress/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/skeleton/style/css'
import 'element-plus/es/components/tag/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import App from './App.vue'
import './styles.css'
import './theme-apple.css'

const app = createApp(App)

for (const component of [ElButton, ElCheckbox, ElCheckboxGroup, ElDialog, ElIcon,
  ElInput, ElOption, ElPagination, ElPopover, ElProgress, ElSelect, ElSkeleton]) app.use(component)
app.mount('#app')
