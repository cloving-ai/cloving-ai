module Slug
  DEFAULT_SEP = "-".freeze

  def self.normalize(text, max_length: nil)
    slug = text.to_s.downcase.gsub(/[^a-z0-9]/, DEFAULT_SEP)
    max_length ? slug[0, max_length] : slug
  end
end
