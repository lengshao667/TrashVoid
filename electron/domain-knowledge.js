// Local purpose descriptions, never cleanup rules. New recognition keeps unknown
// files protected until an explicit cleanup rule or user workflow covers them.
const domains = [
  { id: 'game', name: '游戏与游戏开发', formats: [
    ['program-resource', 'Unreal Engine 资源文件，保存材质、模型或其他游戏素材', 'uasset'],
    ['design-project', 'Unreal Engine 关卡文件，保存游戏场景和物体布局', 'umap'],
    ['program-resource', 'Unreal Engine 配套资源数据，需和对应资源文件一起使用', 'uexp ubulk'],
    ['design-project', 'Unity 场景或预制体文件，保存游戏对象与场景结构', 'unity prefab'],
    ['archive', 'Unity 素材交换包，用于导入项目资源', 'unitypackage'],
    ['program-resource', '游戏或程序资源文件，保存运行时需要的数据', 'asset assets resx resources'],
    ['design-project', 'Godot 场景或资源文件，保存节点、材质和项目素材', 'tscn tres'],
    ['program-resource', '游戏资源包，保存程序运行需要的素材，常见于 Godot 等软件', 'pck'],
    ['program-resource', 'Valve 游戏资源包，保存地图、模型或声音等素材', 'vpk'],
    ['program-resource', 'Bethesda 游戏资源包，保存纹理、模型或声音等素材', 'bsa ba2'],
    ['program-resource', 'Rockstar 游戏资源包，保存游戏内容和素材', 'rpf'],
    ['software-plugin', 'Garry’s Mod 扩展内容包，用于加载附加游戏内容', 'gma'],
    ['design-project', 'Minecraft 世界导出文件，保存可导入的游戏世界', 'mcworld'],
    ['software-plugin', 'Minecraft 资源或行为扩展包，用于修改游戏内容', 'mcpack mcaddon'],
    ['game-save', '游戏存档文件，用于恢复玩家进度，常见于 Bethesda 游戏', 'ess fos'],
    ['development-source', '着色器源文件，用来定义模型表面和画面的渲染效果', 'hlsl glsl frag vert geom tesc tese'],
    ['design-project', 'Unity 着色器图或变体配置，用于制作和管理渲染效果', 'shadergraph shadervariants'],
    ['program-resource', '游戏音频资源或音效库，用于播放配音、音乐和声音效果', 'wem bnk fsb']
  ] },
  { id: 'film', name: '影视与剪辑', formats: [
    ['media-file', '专业音视频素材容器，常用于摄影机录制和后期制作', 'mxf'],
    ['media-file', 'MPEG 视频文件，用于保存视频画面或音视频内容', 'mpg mpeg mpe m2v mpv'],
    ['media-file', '摄影机原始视频素材，常用于后期调色', 'braw r3d ari'],
    ['media-file', '高精度画面文件，常作为影视逐帧图像素材', 'dpx cin exr'],
    ['design-project', '音视频剪辑交换文件，用于在剪辑和音频软件之间传递工程信息', 'aaf omf'],
    ['design-project', '剪辑决定列表，记录片段顺序、时间码和剪辑位置', 'edl'],
    ['design-project', '剪辑时间线交换文件，用于传递镜头和轨道编排', 'otio fcpxml'],
    ['design-project', 'Kdenlive 或 MLT 剪辑工程，记录素材引用和剪辑安排', 'kdenlive mlt'],
    ['design-project', 'Premiere 动态图形模板或标题文件，用于制作字幕和包装效果', 'mogrt prtl'],
    ['media-file', '字幕或歌词时间轴，记录文字与播放时间的对应关系', 'smi sami scc ttml dfxp lrc'],
    ['media-file', '播放列表或流媒体索引，记录媒体地址和播放顺序，并非完整视频', 'm3u m3u8 pls'],
    ['media-file', '音轨索引文件，记录专辑或光盘曲目的分段位置', 'cue'],
    ['media-file', 'Windows 媒体容器，用于保存音频或视频', 'asf']
  ] },
  { id: 'audio', name: '音乐与音频制作', formats: [
    ['media-file', '音频文件，保存录音、音乐或语音内容', 'aif aifc ape amr au snd mka'],
    ['media-file', '高解析度 DSD 音频，用于保存音乐录音', 'dff'],
    ['unknown', 'DSF 文件可能是 DSD 音频或 DAZ 三维场景数据，需结合软件确认', 'dsf'],
    ['media-file', '影视音频流，常用于多声道声音播放', 'ac3 eac3 dts'],
    ['design-project', 'Audacity 音频编辑工程，保存录音和编辑工作', 'aup aup3'],
    ['design-project', 'Adobe Audition 多轨工程，记录音轨编排和混音设置', 'sesx'],
    ['design-project', 'Pro Tools 音频工程，用于录音、剪辑和混音', 'ptx'],
    ['design-project', 'Studio One 或 Nuendo 音频工程，保存音乐制作工作', 'song npr'],
    ['program-resource', '采样音色库，供虚拟乐器加载和演奏', 'sf2 sfz nki nkm'],
    ['software-plugin', 'VST 音频插件或预设，用于扩展音效和虚拟乐器', 'vst3 vstpreset fxp fxb'],
    ['design-project', '乐谱交换文件，记录音符和演奏信息', 'musicxml mxl'],
    ['design-project', 'MuseScore 或 Guitar Pro 乐谱工程', 'mscz mscx gp3 gp4 gp5']
  ] },
  { id: 'photo', name: '摄影与图像', formats: [
    ['media-file', 'JPEG XL 或 JPEG 2000 图片，用于保存图像内容', 'jxl jp2 j2k jpf jpx'],
    ['media-file', '相机原始照片，保留较多用于后期调整的图像数据', 'rw2 pef srw nrw 3fr mef'],
    ['media-file', '纹理图像，常用于游戏、三维模型或图形程序', 'tga dds ktx ktx2 pvr basis'],
    ['design-project', 'Lightroom 照片目录或编辑数据，记录照片组织和调整信息', 'lrcat lrcat-data'],
    ['software-config', 'Lightroom 调整预设，用于重复应用照片编辑效果', 'lrtemplate'],
    ['design-project', 'Capture One 会话或目录数据库，保存照片管理与编辑信息', 'cosessiondb cocatalogdb'],
    ['design-project', 'Photoshop 笔刷、图案或渐变资源，用于图像创作', 'abr pat grd'],
    ['design-project', '矢量图形或打印描述文件，用于排版和图形输出', 'eps epsf ps'],
    ['design-project', '调色查找表，供图像和视频软件转换颜色', 'cube 3dl look'],
    ['software-config', 'Adobe 或媒体软件的元数据文件，可能保存编辑参数和标签', 'xmp']
  ] },
  { id: 'design', name: '设计、动画与三维', formats: [
    ['design-project', '出版排版工程或交换文件，保存页面、文字和版式', 'idml inx indl afpub qxp qxd'],
    ['design-project', 'CorelDRAW 矢量设计工程或模板', 'cdr cdt'],
    ['design-project', 'USD 三维场景文件，保存模型、材质及场景组织', 'usd usda usdc usdz'],
    ['design-project', 'OpenVDB 体积数据，常用于烟雾、云层和流体效果', 'vdb'],
    ['design-project', 'Houdini 场景工程，保存程序化建模和特效制作过程', 'hip hipnc hiplc'],
    ['design-project', 'Nuke 合成脚本或工具集，记录影视特效节点网络', 'nk gizmo'],
    ['design-project', 'Substance 纹理工程或材质包，用于制作表面材质', 'spp sbs sbsar'],
    ['design-project', 'ZBrush 模型或工程，保存数字雕刻工作', 'ztl zpr'],
    ['design-project', '骨骼运动数据，用于角色动画', 'bvh'],
    ['unknown', 'MDD 数据可用于三维模型变形或词典资源，需结合所属软件确认', 'mdd'],
    ['design-project', 'SketchUp 模型或备份，保存建筑与三维设计', 'skp skb'],
    ['design-project', 'Rhino 三维模型文件，保存曲线、曲面和实体设计', '3dm'],
    ['unknown', 'ABC 文件可能是三维动画交换数据或文字乐谱，需结合所属软件确认', 'abc'],
    ['unknown', 'MAT 文件可能保存计算数据或三维材质，需结合所属软件确认', 'mat'],
    ['unknown', 'MAP 文件可用于地图、源码映射或程序调试，单凭扩展名无法确定', 'map']
  ] },
  { id: 'office', name: '办公与阅读', formats: [
    ['document', 'OpenDocument 文档或模板，用于办公编辑和排版', 'odm ott ots otp fodt fods fodp'],
    ['document', '固定版式文档，用于保留页面布局和打印效果', 'xps oxps'],
    ['design-project', 'Visio 图表工程或模板，用于流程图和结构图', 'vsdx vsdm vssx vstx vdx'],
    ['design-project', 'Microsoft Project 项目计划或模板，记录任务和进度安排', 'mpp mpt'],
    ['design-project', '思维导图文件，用于组织想法和知识结构', 'xmind mindnode'],
    ['document', 'LaTeX 排版源文件，用于制作论文和技术文档', 'tex ltx'],
    ['document', '参考文献数据，用于管理论文引用', 'bib ris enl'],
    ['document', '漫画或图文阅读包，用于保存按顺序阅读的页面', 'cbz cbr cb7'],
    ['document', '电子书文件，用于保存可阅读的文字和排版', 'fb2 lit'],
    ['unknown', 'PDB 文件可能是程序调试符号、分子结构或电子书数据，需结合软件确认', 'pdb'],
    ['unknown', 'PUB 文件可能是出版文档或公钥文件，需结合软件和位置确认', 'pub'],
    ['personal-data', '财务软件交换数据，可能包含账户、交易或账务记录', 'ofx qbo qfx qif iif'],
    ['development-source', '翻译资源文件，保存界面文字及其多语言对应关系', 'po pot mo xlf xliff'],
    ['document', 'OCR 识别结果或版面数据，可能对应扫描文档的文字层', 'hocr alto']
  ] },
  { id: 'development', name: '编程与软件开发', formats: [
    ['development-source', 'JavaScript 模块或 TypeScript 模块源文件', 'mjs cjs cts'],
    ['development-source', '程序源代码或脚本，保存软件实现和自动化逻辑', 'fs fsx vb vbs bas asm s pl pm pas pp groovy dart ex exs erl hrl clj cljs cljc scala sc coffee'],
    ['development-source', '样式表源文件，用于定义网页或界面外观', 'less styl'],
    ['development-source', '图形、界面或数据结构定义文件', 'qml xaml graphql gql proto'],
    ['development-source', 'R Markdown 或 Quarto 文档，结合文字与分析代码', 'rmd qmd'],
    ['design-project', '开发工程配置，记录构建目标、依赖和项目组织', 'slnx vcproj vbproj sqlproj rproj xcodeproj'],
    ['program-resource', '编译生成的目标文件或 Java 归档，供链接和部署使用', 'o a war ear'],
    ['program-resource', '程序调试符号或调试数据，用于定位运行问题', 'ilk dSYM'],
    ['software-config', '依赖版本或程序访问锁定文件，不宜当作普通缓存删除', 'lock'],
    ['development-source', 'M 源文件，常用于 MATLAB 计算脚本或 Objective-C 程序', 'm'],
    ['unknown', 'MM 文件可能是思维导图或 Objective-C++ 源码，需结合项目确认', 'mm']
  ] },
  { id: 'ai-data', name: 'AI 与数据处理', formats: [
    ['research-data', 'NumPy 数组数据，保存数值矩阵、特征或计算结果', 'npy npz'],
    ['research-data', 'HDF 科学数据容器，可能保存实验数据或模型参数', 'hdf hdf5 hdf4 h5'],
    ['research-data', '机器学习数据记录，用于保存训练和评估样本', 'tfrecord tfrecords'],
    ['research-data', '逐行结构化记录，常用于数据集、日志和模型训练', 'jsonl ndjson'],
    ['research-data', '列式或结构化数据文件，用于高效分析和交换', 'feather orc avro'],
    ['research-data', '序列化对象数据，常用于 Python 分析或模型保存', 'pkl pickle joblib'],
    ['ai-model', '模型权重或推理格式，供机器学习框架加载', 'caffemodel mlmodel mlpackage pdmodel pdiparams'],
    ['software-config', '参数配置文件，具体作用需结合所属软件确认', 'param'],
    ['program-resource', 'Protocol Buffers 序列化数据，可用于软件通信或模型结构', 'pb']
  ] },
  { id: 'engineering', name: '工程、建筑与制造', formats: [
    ['design-project', 'SolidWorks 工程图，保存零件或装配体的尺寸标注', 'slddrw'],
    ['design-project', 'Inventor 零件、装配或工程图，保存机械设计', 'ipt iam idw ipn'],
    ['design-project', 'Fusion 设计工程或归档，保存三维建模工作', 'f3d f3z'],
    ['design-project', 'FreeCAD 参数化设计工程，保存模型及建模步骤', 'fcstd'],
    ['design-project', '三维实体边界表示数据，用于 CAD 几何交换', 'brep'],
    ['design-project', 'CATIA 零件、装配或工程图文件', 'catpart catproduct catdrawing'],
    ['design-project', 'BIM 建筑信息交换文件，保存建筑构件及属性', 'ifc ifczip'],
    ['design-project', 'Navisworks 模型或缓存文件，用于工程协调和查看', 'nwd nwc'],
    ['design-project', 'MicroStation 设计文件或 CAD 绘图模板', 'dgn dwt'],
    ['design-project', 'KiCad 电路图、电路板或项目文件', 'kicad_sch kicad_pcb kicad_pro kicad_mod'],
    ['design-project', '电子电路原理图或电路板布局文件', 'sch brd pcb'],
    ['design-project', '制造加工指令，常用于三维打印或数控加工', 'gcode gco bgcode'],
    ['unknown', 'GBR 文件可能是电路板制造图层或 GIMP 笔刷，需结合软件确认', 'gbr'],
    ['unknown', 'NC 文件可能是科学数据或数控加工程序，需结合软件确认', 'nc'],
    ['unknown', 'PRT 文件可用于 CAD 零件或输出数据，具体用途需结合软件确认', 'prt']
  ] },
  { id: 'geo-science', name: '地理与科研', formats: [
    ['research-data', '地理要素数据，保存位置、形状和属性', 'geojson gpkg shp'],
    ['research-data', '地图标注文件，保存地理位置及路线', 'kml kmz'],
    ['unknown', 'GPX 文件常用于 GPS 轨迹，也可能是 Guitar Pro 乐谱，需结合来源确认', 'gpx'],
    ['design-project', 'GIS 地图工程，记录图层、样式和数据来源', 'qgs qgz mxd aprx'],
    ['research-data', '压缩点云数据，常用于测绘和三维扫描', 'laz'],
    ['research-data', '天文图像或科学观测数据', 'fits fts'],
    ['research-data', '统计分析数据或工作空间，用于继续数据处理', 'dta rdata rds sas7bdat'],
    ['research-data', 'Origin 科研绘图工程，保存数据和图表', 'opju opj'],
    ['database', '数据表文件，可用于数据库或地理属性数据', 'dbf'],
    ['unknown', 'LAS 文件可能是激光点云或测井记录，需结合数据来源确认', 'las'],
    ['unknown', 'SHX 文件可能是地图索引或 CAD 字形数据，需和配套文件核对', 'shx'],
    ['unknown', 'FIT 文件可能是运动记录或天文数据，需结合来源确认', 'fit']
  ] },
  { id: 'medical-biology', name: '医学与生物数据', formats: [
    ['medical-data', 'DICOM 医学影像文件，可能包含影像及受检者信息', 'dcm dicom'],
    ['medical-data', '医学影像或体积数据，常用于研究和图像分析', 'nii nrrd mha mhd'],
    ['medical-data', '生物序列或测序数据，可能包含个体遗传信息', 'fasta fastq fq fa fna'],
    ['medical-data', '序列比对数据，记录测序片段与参考序列的对应关系', 'bam sam cram']
  ] },
  { id: 'system-network', name: '系统、网络与备份', formats: [
    ['security-data', '网络通信抓包，可能包含访问记录或敏感通信数据', 'pcap pcapng'],
    ['security-data', '浏览器网络请求归档，可能包含登录信息和请求内容', 'har'],
    ['system-data', 'Windows 事件日志，供系统和故障诊断使用', 'evtx'],
    ['software-config', '设备驱动安装说明或软件清单文件', 'inf manifest'],
    ['security-data', '证书、证书请求或证书链文件，用于验证身份', 'cer crt der csr p7b p7c p7s'],
    ['archive', '压缩归档或压缩数据，需确认里面的内容后再处理', 'lz4 lz lzo br snappy txz tbz tbz2'],
    ['backup-file', '磁盘或系统备份，用于恢复文件与系统状态', 'tib tibx mrimg vma'],
    ['disk-image', '光盘轨道或虚拟介质描述，需与配套数据一起使用', 'nrg mds'],
    ['research-data', 'BSON 数据记录，常用于数据库保存和备份', 'bson']
  ] }
]

const domainFormats = domains.flatMap(domain => domain.formats.map(row => [
  row[0], row[1], row[2].toLowerCase(), { domain: domain.id, preserve: true, confidence: row[0] === 'unknown' ? 0.35 : 0.85 }
]))
const compoundFormats = [
  ['.nii.gz', 'medical-data', '压缩的 NIfTI 医学影像，保存扫描图像或研究体积数据', 'medical-biology'],
  ['.fastq.gz', 'medical-data', '压缩的测序读段数据，可能包含个体遗传信息', 'medical-biology'],
  ['.fasta.gz', 'medical-data', '压缩的生物序列数据，用于生物信息分析', 'medical-biology']
]
function contextualFormat(extension, owner = '', target = '') {
  let kind, what, domain
  if (/剪映专业版|CapCut/i.test(owner) && extension === '.material' && /\\resources\\mixmode\\[^\\]+\\[^\\]+\.material$/i.test(target)) {
    [kind, what, domain] = ['program-resource', 'MixMode 混合模式效果目录中的材质资源文件，供对应效果读取；具体参数和依赖关系尚未由公开资料确认', 'video']
  }
  if (/剪映专业版|CapCut/i.test(owner) && extension === '.xshader' && /\\resources\\mixmode\\[^\\]+\\xshader\\[^\\]+\.xshader$/i.test(target)) {
    [kind, what, domain] = ['program-resource', 'MixMode 混合模式效果目录中的着色器资源，供画面渲染效果使用；具体参数和依赖关系尚未由公开资料确认', 'video']
  }
  if (extension === '.mat' && /MATLAB/.test(owner)) [kind, what, domain] = ['research-data', 'MATLAB 数据文件，保存变量、矩阵或计算结果', 'geo-science']
  if (extension === '.mat' && /Unity/.test(owner)) [kind, what, domain] = ['design-project', 'Unity 材质文件，定义游戏物体表面的渲染效果', 'game']
  if (extension === '.sav' && /SPSS/.test(owner)) [kind, what, domain] = ['research-data', 'SPSS 统计数据文件，保存变量及数据记录', 'geo-science']
  if (extension === '.ts' && /\\BDMV\\STREAM\\/i.test(target)) [kind, what, domain] = ['media-file', '蓝光目录中的 MPEG 传输流，保存音视频内容', 'film']
  if (extension === '.abc' && /Blender|Houdini|Maya|3ds Max/.test(owner)) [kind, what, domain] = ['design-project', 'Alembic 动画交换数据，保存模型及随时间变化的几何信息', 'design']
  if (extension === '.abc' && /MuseScore/.test(owner)) [kind, what, domain] = ['design-project', 'ABC 文字乐谱，用文本记录音符和演奏信息', 'audio']
  if (extension === '.gpx' && /Guitar Pro/.test(owner)) [kind, what, domain] = ['design-project', 'Guitar Pro 乐谱工程，保存音符和演奏编排', 'audio']
  if (extension === '.gpx' && /QGIS|ArcGIS|Garmin/.test(owner)) [kind, what, domain] = ['research-data', 'GPS 轨迹交换数据，保存位置、路线及时间信息', 'geo-science']
  if (extension === '.nc' && /MATLAB|QGIS|ArcGIS/.test(owner)) [kind, what, domain] = ['research-data', 'NetCDF 科学数据，用于保存多维观测或计算结果', 'geo-science']
  if (extension === '.nc' && /\\(toolpaths|gcode)\\/i.test(target)) [kind, what, domain] = ['design-project', '数控加工程序，保存机床的加工指令', 'engineering']
  if (extension === '.pdb' && /\\symbols\\/i.test(target)) [kind, what, domain] = ['program-resource', '程序调试符号，帮助定位函数和运行错误', 'development']
  if (extension === '.pdb' && /PyMOL|Chimera/.test(owner)) [kind, what, domain] = ['research-data', '分子结构数据，记录原子坐标和结构信息', 'medical-biology']
  if (extension === '.gbr' && /GIMP/.test(owner)) [kind, what, domain] = ['design-project', 'GIMP 笔刷资源，用于图像绘制', 'photo']
  if (extension === '.gbr' && /KiCad|Altium/.test(owner)) [kind, what, domain] = ['design-project', 'Gerber 电路板制造图层，用于生产和检查 PCB', 'engineering']
  if (extension === '.pub' && /\\(ssh|publickeys)\\/i.test(target)) [kind, what, domain] = ['security-data', '公钥文件，用于身份验证或加密配对', 'system-network']
  if (extension === '.shx' && /QGIS|ArcGIS/.test(owner)) [kind, what, domain] = ['research-data', 'Shapefile 索引，需与地图数据文件配套使用', 'geo-science']
  const ownerSpecific = /剪映专业版|CapCut/i.test(owner) && /\\resources\\mixmode\\/i.test(target)
  return kind ? { kind, what, domain, ownerSpecific, preserve: true, confidence: 0.85 } : null
}
module.exports = { domains, domainFormats, compoundFormats, contextualFormat }
