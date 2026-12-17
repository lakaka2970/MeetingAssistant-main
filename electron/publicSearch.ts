/**
 * Only literals from this catalog may cross the search boundary in public mode.
 * A topic appearing somewhere in a sentence is insufficient: the whole question
 * must fit a supported definition or comparison. Unknown wording skips search.
 */
const topics = [
  'TCP', 'UDP', 'HTTP', 'HTTPS', 'HTTP/2', 'HTTP/3', 'DNS', 'TLS', 'WebSocket',
  'REST', 'GraphQL', 'SQL', 'NoSQL', 'MySQL', 'PostgreSQL', 'Redis', 'Docker', 'Kubernetes',
  'Python', 'Java', 'JavaScript', 'TypeScript', 'C++', 'Rust', 'React', 'Vue',
  'hash table', 'binary search', 'quick sort', 'merge sort', 'linked list', 'binary tree',
  'process', 'thread', 'deadlock', 'garbage collection', 'database index', 'database transaction',
  'machine learning', 'deep learning', 'neural network', 'Transformer', 'attention mechanism',
  'gradient descent', 'overfitting', 'Kalman filter', 'RAG', 'LLM', 'precision', 'recall',
  'linear regression', 'logistic regression', 'standard deviation', 'Bayes theorem',
  '哈希表', '散列表', '二分查找', '快速排序', '归并排序', '链表', '二叉树',
  '进程', '线程', '死锁', '垃圾回收', '数据库索引', '数据库事务', '三次握手', '四次挥手',
  '机器学习', '深度学习', '神经网络', '注意力机制', '梯度下降', '过拟合', '卡尔曼滤波',
  '检索增强生成', '大语言模型', '精确率', '召回率', '线性回归', '逻辑回归', '标准差', '贝叶斯定理',
];
const canonical = new Map(topics.map((topic) => [topic.toLowerCase(), topic]));

function topic(text: string): string | undefined {
  return canonical.get(text.trim().toLowerCase());
}

export function publicSearchQuery(question: string): string | undefined {
  // Bound work and reject multi-line input. Never slice away a private suffix.
  if (question.length > 160 || /[\r\n\u2028\u2029]/.test(question)) return;
  const text = question.normalize('NFKC').trim().replace(/[?。.]$/, '').trim().replace(/ +/g, ' ');

  const pair =
    /^(?:what is the difference between |compare )(.+?) (?:and|vs\.?|with) (.+)$/i.exec(text) ??
    /^(.+?) (?:vs\.?|versus) (.+)$/i.exec(text) ??
    /^(?:请问)?(.+?)(?:和|与|跟)(.+?)(?:有什么区别|有何区别|的区别|有什么不同)$/.exec(text);
  if (pair) {
    const left = topic(pair[1]);
    const right = topic(pair[2]);
    if (left && right && left !== right) return left + ' vs ' + right;
    return;
  }

  const single =
    /^(?:please )?(?:what is|what are|explain|define) (?:an? |the )?(.+)$/i.exec(text) ??
    /^(?:请问|请)?(?:什么是|解释一下|解释|介绍一下|简述)(.+)$/.exec(text) ??
    /^(?:请问)?(.+?)(?:是什么|的原理是什么|的工作原理是什么)$/.exec(text);
  return single ? topic(single[1]) : undefined;
}
