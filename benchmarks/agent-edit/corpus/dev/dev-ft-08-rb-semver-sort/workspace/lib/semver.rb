module Semver
  def self.parse(raw)
    core, pre = raw.split("-", 2)
    nums = core.split(".").map(&:to_i)
    [nums, pre ? pre.split(".") : []]
  end

  def self.compare(a, b)
    a_core, a_pre = parse(a)
    b_core, b_pre = parse(b)
    cmp = a_core <=> b_core
    return cmp unless cmp == 0
    a_pre <=> b_pre
  end

  def self.sort(versions)
    versions.sort { |a, b| compare(a, b) }
  end
end
