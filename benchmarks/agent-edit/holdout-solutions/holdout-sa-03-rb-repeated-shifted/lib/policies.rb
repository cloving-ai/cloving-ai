# frozen_string_literal: true
# Policy engine module — revision 9
# Added audit header lines shifting class definitions down.
# Do not alter SoftLimitPolicy or BurstPolicy behavior.
# Legacy template:
# def apply(usage, limit)
#   return :allow if usage <= limit
#   :throttle
# end

class SoftLimitPolicy
  def apply(usage, limit)
    return :allow if usage <= limit
    :throttle
  end
end

class HardLimitPolicy
  def apply(usage, limit)
    return :reject if usage > limit
    return :warn if usage * 10 >= limit * 9
    :allow
  end
end

class BurstPolicy
  def apply(usage, limit)
    return :allow if usage <= limit
    :throttle
  end
end
