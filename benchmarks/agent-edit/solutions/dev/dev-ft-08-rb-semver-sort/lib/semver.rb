module Semver
  def self.parse(raw)
    core, pre = raw.split("-", 2)
    nums = core.split(".").map(&:to_i)
    [nums, pre ? pre.split(".") : []]
  end

  def self.compare_ident(x, y)
    x_num = /\A\d+\z/.match?(x)
    y_num = /\A\d+\z/.match?(y)
    return x.to_i <=> y.to_i if x_num && y_num
    return -1 if x_num
    return 1 if y_num
    x <=> y
  end

  def self.compare(a, b)
    a_core, a_pre = parse(a)
    b_core, b_pre = parse(b)
    cmp = a_core <=> b_core
    return cmp unless cmp == 0
    return 0 if a_pre.empty? && b_pre.empty?
    return 1 if a_pre.empty?
    return -1 if b_pre.empty?
    max_len = [a_pre.length, b_pre.length].max
    max_len.times do |i|
      return -1 if i >= a_pre.length
      return 1 if i >= b_pre.length
      id_cmp = compare_ident(a_pre[i], b_pre[i])
      return id_cmp unless id_cmp == 0
    end
    0
  end

  def self.sort(versions)
    versions.sort { |a, b| compare(a, b) }
  end
end
