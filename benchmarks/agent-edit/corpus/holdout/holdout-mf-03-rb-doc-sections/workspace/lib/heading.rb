class Heading
  attr_reader :level, :title

  def initialize(level:, title:)
    @level = level
    @title = title
  end
end
