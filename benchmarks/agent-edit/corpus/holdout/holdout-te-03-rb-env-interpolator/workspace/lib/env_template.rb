module EnvTemplate
  VAR_NAME = "[A-Z_][A-Z0-9_]*".freeze

  def self.render(template, env)
    template.gsub(/\$\{(#{VAR_NAME})\}/) do
      key = Regexp.last_match(1)
      env.fetch(key, "")
    end
  end
end
