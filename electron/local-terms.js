const path = require('node:path').win32
const termGroups = [
  ['游戏', [
    ['game games gameplay', '游戏'], ['asset assets', '资源素材'], ['texture textures', '贴图'], ['material materials', '材质'],
    ['mesh meshes', '网格模型'], ['prefab prefabs', '预制体'], ['scene scenes', '场景'], ['level levels', '关卡'],
    ['map maps', '地图'], ['shader shaders', '着色器'], ['shadercache ushaderprecache', '着色器缓存'], ['precache', '预缓存'],
    ['save saves savegame savegames', '游戏存档'], ['replay replays', '回放'], ['mod mods', '模组'], ['dlc', '扩展内容'],
    ['workshop', '创意工坊'], ['blueprint blueprints', '可视化脚本'], ['localization', '本地化资源'],
    ['streamingassets', '流式加载资源'], ['derived', '派生'], ['cooked', '引擎处理后的资源'], ['binaries', '编译后的程序'], ['d3d', 'Direct3D 图形'],
    ['graphics', '图形'], ['launcher', '启动器'], ['engine', '引擎'], ['controller controllers', '控制器'], ['animation animations', '动画']
  ]],
  ['影视', [
    ['footage rushes', '拍摄素材'], ['video videos movie movies', '视频'], ['clip clips', '片段'],
    ['timeline timelines', '时间线'], ['sequence sequences', '序列'], ['render renders rendering', '渲染'],
    ['rendercache', '渲染缓存'], ['mediacache', '媒体缓存'], ['proxy proxies', '代理预览'], ['preview previews', '预览'],
    ['subtitle subtitles caption captions', '字幕'], ['transcode transcoded', '转码'], ['compositing composite', '合成'],
    ['keyframe keyframes', '关键帧'], ['timecode', '时间码'], ['transition transitions', '转场'], ['motion', '运动效果'],
    ['capture captures recording recordings', '录制素材'], ['lut luts', '调色查找表'], ['color colour grading', '调色'],
    ['encode encoding', '编码'], ['decode decoding', '解码'], ['codec codecs', '编解码器'], ['h264 h265 hevc prores', '视频编码']
  ]],
  ['音乐', [
    ['audio sound sounds', '声音'], ['music', '音乐'], ['sample samples', '样本'], ['sampler', '采样器'],
    ['stem stems', '音频分轨'], ['track tracks', '轨道'], ['mix mixdown', '混音'], ['master mastering', '母带处理'],
    ['waveform waveforms', '波形'], ['peak peaks', '峰值'], ['loop loops', '循环片段'], ['instrument instruments', '乐器'],
    ['vocal vocals', '人声'], ['drum drums', '鼓组'], ['midi', '演奏事件'], ['soundfont', '音色库'],
    ['preset presets', '预设'], ['impulse impulses', '脉冲响应'], ['reverb', '混响'], ['equalizer', '均衡器'], ['playlist playlists', '播放列表']
  ]],
  ['摄影', [
    ['photo photos photograph photography', '照片'], ['image images', '图像'], ['raw', '原始素材'],
    ['thumbnail thumbnails', '缩略图'], ['catalog catalogue catalogs', '素材目录'], ['negative negatives', '底片'],
    ['exposure', '曝光'], ['develop', '照片冲洗调整'], ['lens lenses', '镜头'], ['profile profiles', '配置档案'],
    ['metadata', '元数据'], ['sidecar sidecars', '配套编辑记录'], ['panorama panoramas', '全景图'], ['hdr', '高动态范围图像']
  ]],
  ['设计', [
    ['brush brushes', '笔刷'], ['swatch swatches', '色板'], ['palette palettes', '调色板'], ['gradient gradients', '渐变'],
    ['vector vectors', '矢量图形'], ['raster', '栅格图像'], ['layer layers', '图层'], ['mask masks', '蒙版'],
    ['font fonts', '字体'], ['layout layouts', '版式'], ['template templates', '模板'], ['canvas', '画布'],
    ['model models', '模型'], ['sculpt sculpting', '雕刻'], ['rig rigs rigging', '骨骼绑定'], ['skeleton skeletons', '骨架'],
    ['geometry', '几何体'], ['uv uvs', '纹理坐标'], ['bake baked baking', '烘焙'], ['particle particles', '粒子'],
    ['simulation simulations', '模拟'], ['fluid fluids', '流体'], ['volume volumes', '体积数据'], ['alembic', '动画交换数据'],
    ['normals', '法线'], ['displacement', '置换'], ['roughness', '粗糙度'], ['albedo', '基础颜色']
  ]],
  ['办公', [
    ['document documents', '文档'], ['spreadsheet spreadsheets workbook workbooks', '电子表格'],
    ['presentation presentations slides', '演示文稿'], ['report reports', '报告'], ['notes notebook notebooks', '笔记'],
    ['draft drafts', '草稿'], ['attachment attachments', '附件'], ['reference references bibliography', '参考文献'],
    ['citation citations', '引用'], ['chart charts diagram diagrams', '图表'], ['ebook ebooks', '电子书'], ['outline outlines', '大纲']
  ]],
  ['开发', [
    ['source sources src', '源文件'], ['script scripts', '脚本'], ['build builds', '构建产物'], ['dist distribution', '分发产物'],
    ['package packages', '软件包'], ['dependency dependencies', '依赖'], ['module modules', '模块'], ['library libraries', '库'],
    ['runtime', '运行环境'], ['compiler', '编译器'], ['debug debugging', '调试'], ['symbols', '调试符号'],
    ['test tests testing', '测试'], ['fixture fixtures', '测试样本'], ['coverage', '覆盖率'], ['workspace workspaces', '工作区'],
    ['project projects', '项目'], ['repository repositories repo', '代码仓库'], ['node', 'Node 组件'], ['venv', '虚拟环境'],
    ['notebook', '交互式笔记本'], ['config configuration settings', '配置'], ['plugin plugins extension extensions', '扩展插件']
  ]],
  ['AI与数据', [
    ['dataset datasets', '数据集'], ['training train', '训练'], ['inference', '推理'], ['checkpoint checkpoints', '检查点'],
    ['weight weights', '权重'], ['embedding embeddings', '向量表示'], ['tokenizer tokenizers', '分词器'], ['vocabulary vocab', '词表'],
    ['lora loras', 'LoRA 微调模块'], ['vae', '变分自编码器'], ['unet', 'U-Net 网络'], ['controlnet', 'ControlNet 控制网络'],
    ['quantization quantized', '量化'], ['tensor tensors', '张量'], ['optimizer', '优化器'], ['validation', '验证'],
    ['annotation annotations', '标注'], ['label labels', '标签'], ['feature features', '特征'], ['pipeline pipelines', '处理流程'],
    ['database databases', '数据库'], ['index indices', '索引'], ['shard shards', '数据分片'], ['experiment experiments', '实验']
  ]],
  ['工程', [
    ['drawing drawings', '图纸'], ['assembly assemblies', '装配体'], ['part parts', '零件'], ['sketch sketches', '草图'],
    ['bim', '建筑信息模型'], ['cad', '计算机辅助设计'], ['cam', '计算机辅助制造'], ['schematic schematics', '原理图'],
    ['pcb', '电路板'], ['gerber', '电路板制造图层'], ['toolpath toolpaths', '刀具路径'], ['gcode', '加工指令'],
    ['slicer slicing', '切片'], ['manufacturing', '制造'], ['constraint constraints', '约束'], ['solver', '求解器'], ['analysis', '分析']
  ]],
  ['地理科研', [
    ['geodata', '地理数据'], ['terrain', '地形'], ['elevation', '高程'], ['pointcloud', '点云'], ['lidar', '激光测距'],
    ['coordinate coordinates', '坐标'], ['projection projections', '投影'], ['tile tiles', '瓦片'], ['route routes', '路线'],
    ['trajectory trajectories', '轨迹'], ['statistics', '统计'], ['measurement measurements', '测量'], ['observation observations', '观测']
  ]],
  ['医学与生物', [
    ['dicom', '医学影像'], ['nifti', '神经影像数据'], ['segmentation', '分割标注'], ['genome genomics', '基因组'],
    ['sequencing', '测序'], ['alignment', '比对'], ['protein proteins', '蛋白质'], ['microscopy', '显微影像']
  ]],
  ['系统与通用', [
    ['download downloads', '下载'], ['backup backups', '备份'], ['restore recovery', '恢复'], ['snapshot snapshots', '快照'],
    ['archive archives', '归档'], ['export exports', '导出'], ['import imports', '导入'], ['output outputs', '输出'], ['input inputs', '输入'],
    ['cache cached', '缓存'], ['temp temporary tmp', '临时'], ['log logs', '日志'], ['crash crashes', '崩溃'], ['dump dumps', '转储'],
    ['install installer setup', '安装'], ['update updates patch patches', '更新补丁'], ['driver drivers', '驱动'],
    ['network', '网络'], ['packet packets', '数据包'], ['trace traces', '跟踪记录'], ['container containers', '容器'],
    ['virtual', '虚拟'], ['machine machines', '机器'], ['disk', '磁盘'], ['data', '数据'], ['resource resources', '资源'], ['media', '媒体']
  ]]
]
const termMeanings = new Map()
for (const [, group] of termGroups) for (const [aliases, chinese] of group) {
  for (const word of aliases.split(' ')) if (!termMeanings.has(word)) termMeanings.set(word, chinese)
}
const sortedTerms = [...termMeanings.keys()].sort((a, b) => b.length - a.length)
function splitTechnicalWords(value) {
  return String(value || '').replace(/D3D/g, ' d3d ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[\s._-]+/).map(word => word.toLowerCase()).filter(Boolean)
}
function decompose(word, depth = 0) {
  if (termMeanings.has(word)) return [word]
  if (depth >= 7 || word.length > 80) return null
  for (const term of sortedTerms) {
    if (term.length < 3 || !word.startsWith(term)) continue
    const rest = decompose(word.slice(term.length), depth + 1)
    if (rest) return [term, ...rest]
  }
  return null
}
function translateTechnicalName(target, type) {
  const name = path.basename(String(target || ''))
  const stem = type === 'folder' ? name : path.basename(name, path.extname(name))
  if (!stem || stem.length > 160 || !/^[a-zA-Z0-9 ._-]+$/.test(stem)) return null
  const parts = splitTechnicalWords(stem)
  if (!parts.length || parts.length > 8) return null
  const tokens = parts.flatMap(word => decompose(word) || [word])
  if (tokens.length > 8 || !tokens.every(word => termMeanings.has(word))) return null
  return { text: [...new Set(tokens.map(word => termMeanings.get(word)))].join('、'), words: [...new Set(tokens)] }
}

const folderEntries = [
  ['assets|resources|素材|资源', 'program-resource', '资源素材文件夹，通常保存软件或项目需要的内容', 'game'],
  ['textures|贴图', 'design-project', '贴图素材文件夹，保存模型表面使用的图像', 'game'],
  ['materials|材质', 'design-project', '材质文件夹，保存表面颜色和渲染效果的定义', 'game'],
  ['meshes|网格模型', 'design-project', '网格模型文件夹，保存三维物体的形状数据', 'game'],
  ['prefabs|预制体', 'design-project', '预制体文件夹，保存可重复使用的游戏对象', 'game'],
  ['scenes|场景', 'design-project', '场景文件夹，保存画面布局或游戏场景', 'game'],
  ['levels|关卡', 'design-project', '关卡资料文件夹，保存游戏场景及相关内容', 'game'],
  ['replays|回放', 'personal-data', '回放文件夹，通常保存游戏或操作过程的回放记录', 'game'],
  ['dlc', 'program-resource', '扩展内容文件夹，通常保存游戏附加内容', 'game'],
  ['deriveddatacache|ddc', 'application-cache', '派生数据缓存文件夹，用于保存引擎预处理后的资源', 'game'],
  ['footage|rushes|拍摄素材', 'media-file', '拍摄素材文件夹，通常保存原始视频和录制片段', 'film'],
  ['subtitles|captions|字幕', 'media-file', '字幕文件夹，保存与视频配套的文字和时间轴', 'film'],
  ['proxies|代理素材', 'design-project', '代理素材文件夹，保存用于流畅剪辑的低分辨率副本', 'film'],
  ['renders|渲染输出', 'design-project', '渲染输出文件夹，通常保存生成的图像或视频', 'film'],
  ['rendercache|渲染缓存', 'application-cache', '渲染缓存文件夹，用于减少重复计算和加快预览', 'film'],
  ['mediacache|媒体缓存', 'application-cache', '媒体缓存文件夹，保存软件预处理的媒体数据', 'film'],
  ['recordings|captures|录制素材', 'media-file', '录制素材文件夹，保存录音、录像或捕获内容', 'film'],
  ['stems|音频分轨', 'design-project', '音频分轨文件夹，保存分别导出的人声或乐器轨道', 'audio'],
  ['waveforms|peaks|波形', 'design-project', '波形或峰值数据文件夹，用于显示音频预览', 'audio'],
  ['loops|音频循环', 'media-file', '循环片段文件夹，通常保存可重复使用的音乐片段', 'audio'],
  ['instruments|soundfonts|音色库', 'program-resource', '乐器或音色库文件夹，供音乐软件加载和演奏', 'audio'],
  ['vstplugins|音频插件', 'software-plugin', '音频插件文件夹，用于扩展音效和虚拟乐器', 'audio'],
  ['rawphotos|原始照片', 'media-file', '原始照片文件夹，通常保存相机原始图像', 'photo'],
  ['brushes|笔刷', 'design-project', '笔刷素材文件夹，供绘画和图像软件使用', 'photo'],
  ['swatches|palettes|色板', 'design-project', '色板文件夹，保存设计时使用的颜色方案', 'photo'],
  ['luts|调色表', 'design-project', '调色表文件夹，保存图像和视频的颜色转换方案', 'photo'],
  ['fonts|字体', 'font-file', '字体文件夹，保存文字显示和排版使用的字形', 'design'],
  ['rigs|骨骼绑定', 'design-project', '骨骼绑定文件夹，保存三维角色的动画控制数据', 'design'],
  ['simulations|模拟数据', 'design-project', '模拟数据文件夹，通常保存特效或工程模拟内容', 'design'],
  ['templates|模板', 'design-project', '模板文件夹，保存可重复使用的项目或文档布局', 'office'],
  ['drafts|草稿', 'document', '草稿文件夹，保存尚未完成的文档或创作内容', 'office'],
  ['attachments|附件', 'personal-data', '附件文件夹，通常保存邮件或文档附带的资料', 'office'],
  ['projects|项目', 'design-project', '项目文件夹，保存工程、源文件和相关素材', 'development'],
  ['src|source|sources|源码', 'development-source', '源文件目录，通常保存项目代码或原始资料', 'development'],
  ['scripts|脚本', 'development-source', '脚本目录，保存自动化命令或程序代码', 'development'],
  ['datasets|数据集', 'research-data', '数据集文件夹，保存训练、实验或分析用的数据', 'ai-data'],
  ['checkpoints|模型检查点', 'ai-model', '检查点文件夹，通常保存模型参数或任务恢复状态', 'ai-data'],
  ['embeddings|向量表示', 'ai-model', '向量表示文件夹，通常保存检索或模型使用的特征数据', 'ai-data'],
  ['loras|lora', 'ai-model', 'LoRA 模块文件夹，保存用于调整 AI 模型效果的参数', 'ai-data'],
  ['tokenizers|分词器', 'program-resource', '分词器资料文件夹，帮助语言模型把文字转换成词元', 'ai-data'],
  ['drawings|工程图', 'design-project', '工程图文件夹，保存零件或建筑设计图纸', 'engineering'],
  ['schematics|原理图', 'design-project', '原理图文件夹，保存电路或工程连接关系', 'engineering'],
  ['toolpaths|刀具路径', 'design-project', '刀具路径文件夹，保存制造加工的移动轨迹', 'engineering'],
  ['pointclouds|点云', 'research-data', '点云资料文件夹，保存测绘或三维扫描的数据点', 'geo-science'],
  ['geodata|地理数据', 'research-data', '地理数据文件夹，保存地图要素和空间属性', 'geo-science'],
  ['dicom|医学影像', 'medical-data', '医学影像文件夹，可能包含扫描图像和受检者信息', 'medical-biology'],
  ['sequencing|测序数据', 'medical-data', '测序数据文件夹，可能保存生物序列和遗传信息', 'medical-biology'],
  ['exports|导出', 'personal-data', '导出文件夹，通常保存软件导出的成品或交换资料', 'system-network'],
  ['archives|归档', 'backup-file', '归档文件夹，用于集中保存历史资料或压缩文件', 'system-network']
]
const compactName = value => value.toLowerCase().replace(/[\s_-]/g, '')
const localFolders = new Map()
for (const [aliases, kind, what, domain] of folderEntries) for (const name of aliases.split('|')) {
  localFolders.set(compactName(name), { kind, what, domain, preserve: true, confidence: 0.75 })
}
function localFolderRole(target) { return localFolders.get(compactName(path.basename(String(target || '')))) }
module.exports = { termGroups, termMeanings, splitTechnicalWords, translateTechnicalName, localFolderRole, folderEntries }
