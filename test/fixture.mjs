export function fixture(now) {
  return { accounts: ['主力开发','文档助手','代码审查','技术调研','团队备用'].map((name,i) => ({
    id: 'a'+i, provider: i<3 ? 'openai' : 'xai', name, enabled: true,
    plan: i<3 ? 'Pro' : 'SuperGrok', credentialState: 'ready', limitReached: i===4,
    weekly: { usedPercent: [18,54,88,32,100][i], observedAtMs: now,
      resetAtMs: now+[7500,2940,200,6180,45][i]*60000 }
  })) }
}

export function groups() {
  return { groups: [
    { id:'g1', name:'开发组', enabled:true, fastMode:'enabled' },
    { id:'g2', name:'评审组', enabled:true, fastMode:'default' },
    { id:'g3', name:'实验组', enabled:true, fastMode:'ultrafast' },
    { id:'g4', name:'备用组', enabled:false, fastMode:'disabled' }
  ] }
}
